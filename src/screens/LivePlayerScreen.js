import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Image, FlatList, BackHandler, useWindowDimensions, ActivityIndicator, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS } from '../config';
import { useI18n } from '../i18n';
import { usePlayback } from '../context/PlaybackContext';
import * as Store from '../store';
import TVFocusable from '../components/TVFocusable';
import CloseX from '../components/CloseX';
import LiveVideoView, { IS_VLC } from '../video/LiveVideoView';
import { startRecording, stopRecording, isRecordingSupported, isRecordingActive, hasEnoughStorageForRecording } from 'expo-video';
import { useKeepAwake } from 'expo-keep-awake';
import { IS_TV, useTVChannelZap, useTVSelect } from '../tv';
import { getSubtitleStyle, getCachedSubtitleStyle, setSubtitleStyle, SIZE_OPTS, BG_OPTS } from '../subtitleStyle';
import { logEvent } from '../utils/diagLog';

const AUTO_HIDE_MS = 8000;

// `id` isn't always populated (iOS), so fall back to language+label — good
// enough to tell tracks apart within one stream's own track list.
function sameTrack(a, b) {
  if (!a || !b) return false;
  if (a.id != null && b.id != null) return a.id === b.id;
  return a.language === b.language && (a.label || '') === (b.label || '');
}

function qualityFromHeight(h) {
  if (!h) return null;
  if (h >= 2000) return '4K';
  if (h >= 1080) return 'FHD';
  if (h >= 700) return 'HD';
  return 'SD';
}

// Most IPTV channel names carry the quality (…FHD / HD / 4K / UHD / SD).
function qualityFromName(name) {
  const n = (name || '').toUpperCase();
  if (/\b(4K|UHD)\b/.test(n)) return '4K';
  if (/\bFHD\b/.test(n)) return 'FHD';
  if (/\bSD\b/.test(n)) return 'SD';
  if (/\bHD\b|\bHEVC\b/.test(n)) return 'HD';
  return null;
}

function sanitizeFileName(name) {
  return (name || 'Recording').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'Recording';
}

function fmtElapsed(totalSecs) {
  const m = Math.floor(totalSecs / 60);
  const s = totalSecs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Fullscreen view of the SHARED live player. Binds to the same player object the
 * mini preview uses, so opening/closing fullscreen never restarts the stream.
 *
 * Remote controls (TV):
 *  - UP / DOWN         zap to the previous / next channel (while just watching);
 *                      the info bar pops up briefly afterwards to confirm what
 *                      you landed on, same as it would after opening a channel
 *                      from the list
 *  - SELECT / OK       reveals the info bar + icons (while just watching) — the
 *                      channel list itself opens from the ☰ icon in that bar
 *  - BACK              1st press: hides the info bar if it's showing
 *                      2nd press (bar already hidden): leaves fullscreen back
 *                      to Browse — same channel keeps playing in the mini player
 * There's no play/pause or prev/next button row any more — channel switching
 * happens via the D-pad directly or through the channel list, which is faster
 * on a remote than aiming at a small on-screen button.
 */
export default function LivePlayerScreen({ navigation }) {
  const { t } = useI18n();
  const { player, liveUri, liveHeaders, livePlaying, reportLiveError, reportLiveLoaded, liveItem, liveList, playError, playLive } = usePlayback();
  const { width: winW, height: winH } = useWindowDimensions();
  // Phones have no equivalent of App.js's IS_TV-gated keep-awake — the
  // normal OS screen-timeout (whatever the user set, e.g. 15 min on a
  // Galaxy) applies everywhere by default, including here, where the user
  // is actively watching but never touching the screen for long stretches.
  // Locked to a distinct tag so leaving this screen only releases THIS
  // lock, not App.js's separate always-on TV lock.
  useKeepAwake('dpx-live-player');

  const [showControls, setShowControls] = useState(true);
  const [audioTracks, setAudioTracks] = useState([]);
  const [subtitleTracks, setSubtitleTracks] = useState([]);
  // Currently-active tracks — without these, reopening the panel after
  // picking a language always looked like nothing had been selected.
  const [curAudioTrack, setCurAudioTrack] = useState(null);
  const [curSubtitleTrack, setCurSubtitleTrack] = useState(null);
  const [trackPanel, setTrackPanel] = useState(null); // null | 'audio' | 'subs'
  // Seeded from the synchronous cache, NOT the default: on iOS the style is
  // baked into the VLC init options, so starting with a wrong value and
  // correcting it after the async storage read forced a stream reload right
  // after entering fullscreen (see subtitleStyle.js).
  const [subStyle, setSubStyle] = useState(getCachedSubtitleStyle());
  const [subStylePanel, setSubStylePanel] = useState(false); // separate from trackPanel — its own button
  useEffect(() => { getSubtitleStyle().then(setSubStyle); }, []);
  function applySubStyle(next) { setSubStyle(next); setSubtitleStyle(next); }
  const [channelList, setChannelList] = useState(false);
  const [isFav, setIsFav] = useState(false);
  const [res, setRes] = useState(null); // { w, h }
  const [fit, setFit] = useState('fill'); // default Stretch | 'contain' (Original) | 'cover' (Fill)
  // Restarts the auto-hide countdown on every interaction — bump() alone
  // couldn't while the bar was already visible (same state value → the
  // effect never re-ran → the original 8s timer kept counting).
  const [uiTick, setUiTick] = useState(0);
  const hideTimer = useRef(null);

  // ANDROID ONLY — mini and fullscreen both attach their own <VideoView> to
  // the SAME shared expo-video player (see PlaybackContext), and attaching a
  // player's video output to a surface is exclusive: whichever view binds
  // last wins, and native teardown of the mini's old surface isn't
  // synchronized with React's commit (it happens on Android's own view/GL
  // thread), so there's a real race between the mini's surface releasing and
  // this screen's surface attaching. When it goes the wrong way, this screen
  // used to mount its <VideoView> immediately with nothing covering it, so an
  // unbound TextureView's default (often blue-tinted, uninitialized YUV
  // buffer) showed directly and stayed stuck, with no error ever firing since
  // the stream itself never actually failed. A short mount delay here gives
  // the mini's teardown a safety margin to finish before this screen's
  // <VideoView> even attaches — turning the race into a guaranteed sequence —
  // with a spinner covering the gap instead of raw blue. iOS/VLC has no
  // shared-surface exclusivity problem (LiveVideoView is driven by props on a
  // mounted component, not a shared native player object), so this is skipped
  // entirely there — `videoReady` starts true and never changes.
  const [videoReady, setVideoReady] = useState(IS_VLC || Platform.OS !== 'android');
  useEffect(() => {
    logEvent('fullscreen', 'LivePlayerScreen mounted', { channel: liveItem?.name });
    if (IS_VLC || Platform.OS !== 'android') return;
    setVideoReady(false);
    logEvent('fullscreen', 'videoReady delay started (220ms safety margin before attaching surface)');
    const timer = setTimeout(() => {
      setVideoReady(true);
      logEvent('fullscreen', 'videoReady delay finished — attaching fullscreen VideoView now');
    }, 220);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live recording — Android only, and only on devices that support it
  // (Android 10+, see isRecordingSupported()). See TeeDataSource.kt patched
  // into expo-video: mirrors the player's own connection to a temp file (no
  // second connection opened, safe even on single-connection subscriptions),
  // then remuxes to .mp4 and saves to the public Gallery on stop.
  const [recordingSupported] = useState(() => !IS_VLC && isRecordingSupported());
  const [recording, setRecording] = useState(false);
  const [recordSaving, setRecordSaving] = useState(false); // true while the post-stop remux/save is in flight
  const [recordSecs, setRecordSecs] = useState(0);
  const [recordMsg, setRecordMsg] = useState(null);
  const recordTimerRef = useRef(null);
  const recordMsgTimerRef = useRef(null);
  // So the unmount/channel-change safety-net effect (below) can always finish
  // whatever the LATEST toggle started, without stale closures over `recording`.
  const recordingRef = useRef(false);

  function showRecordMsg(msg) {
    setRecordMsg(msg);
    clearTimeout(recordMsgTimerRef.current);
    recordMsgTimerRef.current = setTimeout(() => setRecordMsg(null), 2800);
  }

  async function stopRecordingIfActive() {
    if (!recordingRef.current) return;
    clearInterval(recordTimerRef.current);
    recordingRef.current = false;
    setRecording(false);
    setRecordSecs(0);
    setRecordSaving(true);
    const result = await stopRecording();
    setRecordSaving(false);
    // `error`/`tracks` were temporary diagnostics surfaced in the toast
    // itself while chasing the audio-sync/track bugs (no adb access on most
    // of the boxes this runs on). Now that those are confirmed fixed, real
    // users just see a clean saved/failed message — the raw native details
    // still go to the console for any future debugging.
    console.log('[DPX record] stopRecording result:', result);
    showRecordMsg(result?.uri ? t('recordingSaved') : t('recordingFailed'));
  }

  function toggleRecording() {
    if (IS_VLC || !recordingSupported || recordSaving) return;
    if (recording) { stopRecordingIfActive(); return; }
    if (!hasEnoughStorageForRecording()) { showRecordMsg(t('storageFull')); return; }
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const fileNameBase = `${sanitizeFileName(liveItem?.name)}_${ts}`;
    const started = startRecording(fileNameBase);
    if (started) {
      recordingRef.current = true;
      setRecording(true);
      setRecordSecs(0);
      recordTimerRef.current = setInterval(() => {
        // Also catches storage filling up MID-recording: the native side
        // stops writing silently (TeeDataSource.kt) the instant a write
        // fails, so isRecordingActive() flips to false on its own — this
        // tick notices that and finalizes right away instead of letting the
        // timer keep ticking for a recording that's already dead.
        if (recordingRef.current && !isRecordingActive()) { stopRecordingIfActive(); return; }
        setRecordSecs((s) => s + 1);
      }, 1000);
    } else {
      showRecordMsg(t('recordingFailed'));
    }
  }

  // Never leave a recording dangling: finalize it the moment the channel
  // changes (so the file isn't a mix of two channels) or this screen unmounts.
  // Fire-and-forget on purpose — a screen that's gone can't await a promise
  // to update its own state, but the native side finishes the save regardless.
  useEffect(() => {
    return () => {
      if (recordingRef.current) {
        clearInterval(recordTimerRef.current);
        recordingRef.current = false;
        stopRecording();
      }
    };
  }, [liveItem?.streamId]);

  // Android/expo-video track discovery. Skipped on iOS — there the shared
  // expo-video `player` has a null source (VLC does the actual playing), so
  // its track lists are empty and would just clobber the VLC-populated ones.
  // iOS tracks come from onVlcLoad below instead.
  useEffect(() => {
    if (IS_VLC || !player) return;
    const audioSub = player.addListener('availableAudioTracksChange', ({ availableAudioTracks }) => setAudioTracks(availableAudioTracks || []));
    const subsSub = player.addListener('availableSubtitleTracksChange', ({ availableSubtitleTracks }) => setSubtitleTracks(availableSubtitleTracks || []));
    const audioChangeSub = player.addListener('audioTrackChange', ({ audioTrack }) => setCurAudioTrack(audioTrack || null));
    const subsChangeSub = player.addListener('subtitleTrackChange', ({ subtitleTrack }) => setCurSubtitleTrack(subtitleTrack || null));
    setAudioTracks(player.availableAudioTracks || []);
    setSubtitleTracks(player.availableSubtitleTracks || []);
    setCurAudioTrack(player.audioTrack || null);
    setCurSubtitleTrack(player.subtitleTrack || null);
    return () => { audioSub.remove(); subsSub.remove(); audioChangeSub.remove(); subsChangeSub.remove(); };
  }, [player]);

  // iOS/VLC: tracks arrive per-stream via the fullscreen player's onLoad.
  // Each channel switch re-fires this (new source → new onLoad), so it also
  // naturally resets the selection to the new channel's default audio + subs
  // off. VLC always includes an id:-1 "Disable" entry in each list — drop it
  // (subtitles get an explicit Off row that maps to -1; audio isn't disabled).
  function onVlcLiveLoad(info) {
    reportLiveLoaded();
    const aud = (info?.audioTracks || []).filter((tr) => tr.id !== -1);
    const sub = (info?.textTracks || []).filter((tr) => tr.id !== -1);
    setAudioTracks(aud);
    setSubtitleTracks(sub);
    setCurAudioTrack(aud[0] || null);
    setCurSubtitleTrack(null);
    // VLC reports frame size here — feeds the same quality badge the
    // expo-video path derives from its video track size on Android.
    const sz = info?.videoSize;
    if (sz?.width && sz?.height) setRes({ w: sz.width, h: sz.height });
  }

  // Resolution / quality. The track size often isn't populated yet when
  // sourceLoad fires on a live stream, so poll briefly until it appears —
  // that's why the resolution only showed sometimes. Re-runs per channel.
  useEffect(() => {
    setRes(null);
    if (IS_VLC || !player) return; // iOS gets res from onVlcLiveLoad instead
    const readRes = () => {
      const tr = player.currentVideoTrack || (player.availableVideoTracks || [])[0];
      const size = tr?.size;
      if (size?.width && size?.height) { setRes({ w: size.width, h: size.height }); return true; }
      return false;
    };
    const srcSub = player.addListener('sourceLoad', readRes);
    const vidSub = player.addListener('videoTrackChange', readRes);
    const poll = setInterval(() => { if (readRes()) clearInterval(poll); }, 700);
    const pollStop = setTimeout(() => clearInterval(poll), 15000);
    readRes();
    return () => { srcSub.remove(); vidSub.remove(); clearInterval(poll); clearTimeout(pollStop); };
  }, [player, liveItem?.streamId]);

  useEffect(() => {
    let alive = true;
    (async () => { const favs = await Store.favs(); if (alive && liveItem) setIsFav(favs.some((f) => Store.idOf(f) === Store.idOf(liveItem))); })();
    return () => { alive = false; };
  }, [liveItem]);

  useEffect(() => {
    clearTimeout(hideTimer.current);
    if (showControls && !trackPanel && !channelList && !subStylePanel) hideTimer.current = setTimeout(() => setShowControls(false), AUTO_HIDE_MS);
    return () => clearTimeout(hideTimer.current);
  }, [showControls, trackPanel, channelList, subStylePanel, uiTick]);

  function bump() { setShowControls(true); setUiTick((n) => n + 1); }
  async function toggleFav() { if (!liveItem) return; await Store.toggleFav(liveItem); setIsFav((v) => !v); bump(); }
  // VLC (iOS) switches via the audioTrackId/subtitleTrackId props on the
  // fullscreen LiveVideoView (derived from these state values); expo-video
  // takes the track object imperatively.
  function selectAudioTrack(tr) { if (!IS_VLC) player.audioTrack = tr; setCurAudioTrack(tr); setTrackPanel(null); }
  function selectSubtitleTrack(tr) { if (!IS_VLC) player.subtitleTrack = tr; setCurSubtitleTrack(tr); setTrackPanel(null); }
  // Guarded by recordSaving: the post-stop remux/transcode is real work (a
  // few seconds, not instant) — leaving the screen while it's in flight used
  // to silently swallow the "Recording saved"/"failed" toast, since the
  // still-running promise would resolve into a component that's already
  // unmounted. Blocking the leave (with a reminder) instead of racing it is
  // simpler and more honest than trying to make the toast survive navigation.
  function closeKeepPlaying() {
    if (recordSaving) { showRecordMsg(t('recording')); return; }
    navigation.goBack();
  }
  function cycleFit() { setFit((f) => (f === 'contain' ? 'cover' : f === 'cover' ? 'fill' : 'contain')); bump(); }
  function openChannelList() { setChannelList(true); }
  function pickChannel(ch) { playLive(ch, liveList); setChannelList(false); bump(); }

  const hasList = liveList && liveList.length > 1;
  // Prev/next channel — driven by the D-pad UP/DOWN on TV (below) and by the
  // on-screen ⏮/⏭ buttons on phone (which has no remote to zap with).
  function prevChannel() { if (hasList) { playLive(liveList[(idxOf(liveList, liveItem) - 1 + liveList.length) % liveList.length], liveList); bump(); } }
  function nextChannel() { if (hasList) { playLive(liveList[(idxOf(liveList, liveItem) + 1) % liveList.length], liveList); bump(); } }

  // UP/DOWN zap only while nothing else is open — with the info bar or an
  // overlay up, the D-pad needs to move focus between buttons/rows instead.
  useTVChannelZap({
    enabled: hasList && !trackPanel && !channelList && !subStylePanel && !playError,
    onPrev: prevChannel,
    onNext: nextChannel,
  });
  // SELECT/OK reveals the player options (info bar + icons) — the channel
  // list itself opens from the ☰ icon inside that bar. Only enabled while
  // the bar is hidden: useTVEventHandler is a GLOBAL listener that fires on
  // every OK press regardless of what's focused, so leaving this on while the
  // bar's buttons are showing would fire bump() at the same time as whatever
  // button is actually focused (e.g. pressing OK on the fav star would both
  // toggle favorite AND re-trigger this). Same reason it must also check
  // !playError — without it, pressing OK on the error card's "Back to
  // Channels" button also fired this globally, which is exactly why that
  // button looked broken/unresponsive.
  useTVSelect({ enabled: !showControls && !trackPanel && !channelList && !subStylePanel && !playError, onSelect: bump });

  // Hardware BACK: first press hides the info bar if it's up; only a second
  // press (bar already hidden) actually leaves fullscreen. Closing an overlay
  // (channel list / track panel) always takes priority over both.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (subStylePanel) { setSubStylePanel(false); return true; }
      if (trackPanel) { setTrackPanel(null); return true; }
      if (channelList) { setChannelList(false); return true; }
      if (showControls) { setShowControls(false); return true; }
      closeKeepPlaying();
      return true;
    });
    return () => sub.remove();
  }, [trackPanel, channelList, showControls, subStylePanel]);

  const q = qualityFromHeight(res?.h) || qualityFromName(liveItem?.name);

  return (
    <View style={styles.wrap}>
      {videoReady ? (
        <LiveVideoView
          player={player}
          uri={liveUri}
          headers={liveHeaders}
          playing={livePlaying}
          onError={reportLiveError}
          onLoad={onVlcLiveLoad}
          audioTrackId={curAudioTrack ? curAudioTrack.id : undefined}
          subtitleTrackId={curSubtitleTrack ? curSubtitleTrack.id : -1}
          style={StyleSheet.absoluteFill}
          contentFit={fit}
          subtitleStyle={subStyle}
        />
      ) : (
        // ANDROID ONLY — see the videoReady effect above. Covers the mini→
        // fullscreen surface-handoff race with a spinner instead of letting
        // an unbound TextureView's raw (often blue-tinted) buffer show.
        <View style={[StyleSheet.absoluteFill, styles.videoHandoffOverlay]}>
          <ActivityIndicator size="large" color={COLORS.gold} />
        </View>
      )}

      {/* Every fallback container (see PlaybackContext's retry chain) failed
          for this channel — say so instead of leaving a frozen/black frame,
          and offer a way out instead of a dead end. */}
      {playError ? (
        <View style={[styles.errorOverlay, { width: winW, height: winH }]} pointerEvents="box-none">
          <View style={styles.errorCard}>
            <View style={styles.errorIconRing}>
              <Ionicons name="warning" size={24} color={COLORS.red} />
            </View>
            <Text style={styles.errorTitle}>{t('errorTitle')}</Text>
            <Text style={styles.errorText}>{t('cantPlayStream')}</Text>
            <TVFocusable style={styles.errorBtn} onPress={closeKeepPlaying} hasTVPreferredFocus>
              <Text style={styles.errorBtnText}>{t('backToChannels')}</Text>
            </TVFocusable>
          </View>
        </View>
      ) : null}

      {/* Tap-catcher — on phone, tapping empty space toggles the info bar (no
          remote to press SELECT with). On TV this Pressable is still here for
          hasTVPreferredFocus bookkeeping but SELECT is handled globally above.
          Must go 'none' while the error card is up: this renders AFTER (so
          visually ON TOP of) the error overlay above, and being absoluteFill
          it was swallowing every tap on the whole screen — including taps on
          "Back to Channels" — before the button underneath ever saw them. */}
      <Pressable style={StyleSheet.absoluteFill} onPress={() => { if (!IS_TV) { setShowControls((v) => !v); setUiTick((n) => n + 1); } }} pointerEvents={IS_TV || playError || trackPanel || channelList || subStylePanel ? 'none' : 'auto'} />

      {showControls && !trackPanel && !channelList && !subStylePanel ? (
        <>
          {/* Top-right icon row */}
          <View style={styles.topRow}>
            <TVFocusable style={styles.iconBtn} onPress={toggleFav} hasTVPreferredFocus hitSlop={8}>
              <Ionicons name={isFav ? 'star' : 'star-outline'} size={18} color={isFav ? COLORS.gold : '#fff'} />
            </TVFocusable>
            {/* Audio + subtitle track selection: works on both engines now
                (VLC switches via LiveVideoView's audioTrackId/subtitleTrackId
                props). */}
            <TVFocusable style={styles.iconBtn} onPress={() => setTrackPanel('audio')} hitSlop={8}>
              <Ionicons name="musical-notes-outline" size={17} color="#fff" />
            </TVFocusable>
            <TVFocusable style={styles.iconBtn} onPress={() => setTrackPanel('subs')} hitSlop={8}>
              <Ionicons name="language-outline" size={19} color="#fff" />
            </TVFocusable>
            {/* Subtitle STYLE — Android applies it live via expo-video's
                subtitleStyle prop, works fine, stays enabled. iOS/VLC
                applies it through libVLC freetype init options, forcing a
                full reload — same mechanism proven on the VOD player to
                lose/scramble the current subtitle track selection, several
                rounds of fixes couldn't reliably solve it. Hidden on iOS
                until there's a real fix. */}
            {!IS_VLC ? (
              <TVFocusable style={styles.iconBtn} onPress={() => setSubStylePanel(true)} hitSlop={8}>
                <Ionicons name="color-palette-outline" size={18} color="#fff" />
              </TVFocusable>
            ) : null}
            {/* Live recording — Android only, and only on devices that
                support it (Android 10+ — see isRecordingSupported()). See
                TeeDataSource.kt patched into expo-video for why this never
                costs a 2nd connection. */}
            {!IS_VLC && recordingSupported ? (
              <TVFocusable style={styles.fitBtn} onPress={toggleRecording} hitSlop={8}>
                <Ionicons name={recording ? 'radio-button-on' : 'radio-button-on-outline'} size={15} color={recording ? COLORS.red : '#fff'} style={{ marginRight: 5 }} />
                <Text style={[styles.fitTxt, recording && { color: COLORS.red }]}>
                  {recordSaving ? t('recording') : recording ? fmtElapsed(recordSecs) : t('record')}
                </Text>
              </TVFocusable>
            ) : null}
            {/* iOS/VLC always plays Stretch now — no toggle. libVLC's aspect
                handling only ever applies reliably at player creation, not
                as a live correction, so "toggle back and forth" was
                fundamentally unreliable there. Removing the choice removes
                the failure case entirely; Android's picture-mode button is
                unaffected. */}
            {!IS_VLC ? (
              <TVFocusable style={styles.fitBtn} onPress={cycleFit} hitSlop={8}>
                <Ionicons name="scan-outline" size={15} color="#fff" style={{ marginRight: 5 }} />
                <Text style={styles.fitTxt}>{fitLabel(fit, t)}</Text>
              </TVFocusable>
            ) : null}
            <TVFocusable style={styles.iconBtn} onPress={openChannelList} hitSlop={8}>
              <Ionicons name="list-outline" size={20} color="#fff" />
            </TVFocusable>
            <CloseX onPress={closeKeepPlaying} style={styles.iconBtn} size={17} />
          </View>

          {/* CH−/CH+ prev/next — PHONE ONLY (no D-pad there). They were tried
              on TV too but clashed with UP/DOWN zapping in practice, so TV
              keeps the classic set-top-box way: UP/DOWN while just watching. */}
          {!IS_TV && hasList ? (
            <View style={styles.centerControls} pointerEvents="box-none">
              <TVFocusable style={styles.zapBtn} onPress={prevChannel}>
                <Text style={styles.zapIcon}>‹</Text>
                <Text style={styles.zapLabel}>CH−</Text>
              </TVFocusable>
              <TVFocusable style={styles.zapBtn} onPress={nextChannel}>
                <Text style={styles.zapIcon}>›</Text>
                <Text style={styles.zapLabel}>CH+</Text>
              </TVFocusable>
            </View>
          ) : null}

          {/* Bottom INFO BAR — logo · name · PLAYING · quality · resolution + gold underline */}
          <View style={styles.infoBar}>
            <View style={styles.infoRow}>
              {liveItem?.logo ? <Image source={{ uri: liveItem.logo }} style={styles.chanLogo} resizeMode="contain" /> : <View style={[styles.chanLogo, styles.chanLogoPh]}><Ionicons name="radio-outline" size={15} color="#fff" /></View>}
              <Text style={styles.chanName} numberOfLines={1}>{liveItem ? liveItem.name : ''}</Text>
              <View style={styles.infoRight}>
                {recording ? <View style={styles.recTag}><Text style={styles.recTagText}>● REC {fmtElapsed(recordSecs)}</Text></View> : null}
                <View style={styles.playingTag}><Text style={styles.playingText}>● {t('playing')}</Text></View>
                {q ? <Text style={styles.qualityTag}>{q}</Text> : null}
                {res ? <Text style={styles.resText}>{res.w}×{res.h}</Text> : null}
              </View>
            </View>
          </View>
        </>
      ) : null}
      {recordMsg ? (
        <View style={styles.recToast} pointerEvents="none">
          <Text style={styles.recToastText}>{recordMsg}</Text>
        </View>
      ) : null}

      {channelList ? (
        <View style={styles.chList}>
          <View style={styles.chListHead}>
            <Text style={styles.chListTitle}>{t('liveTv')}</Text>
            <CloseX onPress={() => setChannelList(false)} style={styles.trackClose} />
          </View>
          <FlatList
            data={liveList}
            keyExtractor={(c) => Store.idOf(c)}
            style={styles.chListBody}
            contentContainerStyle={{ padding: 10, gap: 6 }}
            initialNumToRender={14}
            windowSize={5}
            getItemLayout={(_, index) => ({ length: 50, offset: 56 * index, index })}
            renderItem={({ item, index }) => {
              const active = liveItem && Store.idOf(liveItem) === Store.idOf(item);
              // EXACTLY ONE row may claim preferred focus. `active || index===0`
              // let row 0 AND the playing row both claim it whenever the playing
              // channel wasn't first — two claimants make Android's focus land
              // unpredictably. idxOf falls back to 0 when nothing is playing.
              return (
                <TVFocusable
                  style={[styles.chRow, active && styles.chRowActive]}
                  focusScale={1}
                  onPress={() => pickChannel(item)}
                  hasTVPreferredFocus={index === idxOf(liveList, liveItem)}
                >
                  {item.logo ? <Image source={{ uri: item.logo }} style={styles.chLogo} resizeMode="contain" resizeMethod="resize" fadeDuration={0} /> : <View style={[styles.chLogo, styles.chanLogoPh]}><Ionicons name="radio-outline" size={11} color="#fff" /></View>}
                  <Text style={[styles.chName, active && { color: '#201500' }]} numberOfLines={1}>{item.name}</Text>
                </TVFocusable>
              );
            }}
          />
        </View>
      ) : null}

      {trackPanel ? (
        <View style={styles.trackPanel}>
          {/* One button, one list — no tab switcher. Audio and Subtitles are
              separate icons in the control row precisely so each opens its
              own single-purpose panel; showing both as switchable tabs here
              defeated that and just relisted the other button's content. */}
          <View style={styles.trackTabs}>
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              {trackPanel !== 'audio' ? <Ionicons name="language-outline" size={16} color={COLORS.gold} /> : null}
              <Text style={[styles.trackTabText, styles.trackTabTextActive, { fontSize: styles.trackPanelTitle.fontSize, paddingVertical: styles.trackPanelTitle.paddingVertical }]}>
                {trackPanel === 'audio' ? t('audio') : t('subtitles')}
              </Text>
            </View>
            <CloseX onPress={() => { setTrackPanel(null); bump(); }} style={styles.trackClose} hasTVPreferredFocus />
          </View>
          <FlatList
            style={styles.trackList}
            contentContainerStyle={{ padding: 10, gap: 6 }}
            data={trackPanel === 'audio' ? audioTracks : subtitleTracks}
            keyExtractor={(tr, i) => tr.id || String(i)}
            ListEmptyComponent={trackPanel === 'audio' ? <Text style={styles.trackEmpty}>—</Text> : null}
            ListHeaderComponent={trackPanel === 'subs' ? (
              <TVFocusable style={[styles.trackItem, !curSubtitleTrack && styles.trackItemActive]} focusScale={1} onPress={() => selectSubtitleTrack(null)}>
                <Text style={[styles.trackItemText, !curSubtitleTrack && styles.trackItemTextActive]}>{t('off')}</Text>
                {!curSubtitleTrack ? <Text style={styles.trackCheck}>✓</Text> : null}
              </TVFocusable>
            ) : null}
            renderItem={({ item: tr, index: i }) => {
              const active = sameTrack(tr, trackPanel === 'audio' ? curAudioTrack : curSubtitleTrack);
              return (
                <TVFocusable key={tr.id || i} style={[styles.trackItem, active && styles.trackItemActive]} focusScale={1} onPress={() => (trackPanel === 'audio' ? selectAudioTrack(tr) : selectSubtitleTrack(tr))}>
                  <Text style={[styles.trackItemText, active && styles.trackItemTextActive]}>{tr.label || tr.language || tr.name || `Track ${i + 1}`}</Text>
                  {active ? <Text style={styles.trackCheck}>✓</Text> : null}
                </TVFocusable>
              );
            }}
          />
        </View>
      ) : null}

      {subStylePanel ? (
        <View style={styles.trackPanel}>
          <View style={styles.trackTabs}>
            <Text style={[styles.trackTabText, styles.trackTabTextActive, { flex: 1, textAlign: 'center', paddingVertical: 12 }]}>{t('subtitleStyle')}</Text>
            <CloseX onPress={() => { setSubStylePanel(false); bump(); }} style={styles.trackClose} />
          </View>
          <View style={{ padding: 12, gap: 14 }}>
            <View>
              <Text style={styles.subStyleLabel}>{t('subtitleSize')}</Text>
              <View style={styles.subStyleRow}>
                {SIZE_OPTS.map((opt) => (
                  <TVFocusable
                    key={opt.value}
                    style={[styles.subStyleChip, subStyle.sizeScale === opt.value && styles.subStyleChipActive]}
                    onPress={() => applySubStyle({ ...subStyle, sizeScale: opt.value })}
                    hasTVPreferredFocus={opt.value === subStyle.sizeScale}
                  >
                    <Text style={[styles.subStyleChipText, subStyle.sizeScale === opt.value && styles.subStyleChipTextActive]}>{opt.label}</Text>
                  </TVFocusable>
                ))}
              </View>
            </View>
            <View>
              <Text style={styles.subStyleLabel}>{t('subtitleBackground')}</Text>
              <View style={styles.subStyleRow}>
                {BG_OPTS.map((bg) => (
                  <TVFocusable
                    key={bg}
                    style={[styles.subStyleChip, subStyle.background === bg && styles.subStyleChipActive]}
                    onPress={() => applySubStyle({ ...subStyle, background: bg })}
                  >
                    <Text style={[styles.subStyleChipText, subStyle.background === bg && styles.subStyleChipTextActive]}>
                      {bg === 'none' ? t('bgNone') : bg === 'solid' ? t('bgSolid') : t('bgSemi')}
                    </Text>
                  </TVFocusable>
                ))}
              </View>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function idxOf(list, item) {
  if (!item) return 0;
  const i = list.findIndex((c) => Store.idOf(c) === Store.idOf(item));
  return i === -1 ? 0 : i;
}

function fitLabel(fit, t) {
  return fit === 'contain' ? t('fitOriginal') : fit === 'cover' ? t('fitFill') : t('fitStretch');
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#000' },
  videoHandoffOverlay: { backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },

  // position:absolute + explicit width/height (not just absoluteFillObject)
  // is deliberate: on some Android TV boxes a flex:1 ancestor sitting behind
  // a native VideoView surface didn't reliably report its full measured
  // height back up, which pulled this overlay's vertical center up toward
  // the top of the screen instead of the middle. Pinning literal window
  // dimensions sidesteps that entirely.
  errorOverlay: { position: 'absolute', top: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(6,9,15,0.82)' },
  errorCard: {
    width: 340, maxWidth: '86%', alignItems: 'center', gap: 8, padding: 26, borderRadius: 20,
    backgroundColor: 'rgba(15,20,30,0.97)', borderWidth: 1, borderColor: 'rgba(255,192,31,0.22)',
    shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 10,
  },
  errorIconRing: {
    width: 56, height: 56, borderRadius: 28, marginBottom: 4,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(240,82,75,0.12)', borderWidth: 1.5, borderColor: 'rgba(240,82,75,0.4)',
  },
  errorIcon: { fontSize: 24 },
  errorTitle: { color: '#fff', fontSize: 17, fontWeight: '800', textAlign: 'center' },
  errorText: { color: COLORS.text2, fontSize: 13.5, fontWeight: '500', textAlign: 'center', lineHeight: 19 },
  errorBtn: { marginTop: 10, paddingVertical: 12, paddingHorizontal: 30, borderRadius: 999, backgroundColor: COLORS.gold },
  errorBtnText: { color: '#201500', fontWeight: '800', fontSize: 13.5 },

  topRow: {
    position: 'absolute', top: 0, right: 0, flexDirection: 'row', gap: 8,
    paddingTop: 14, paddingHorizontal: 14, paddingBottom: 26,
  },
  iconBtn: { width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' },
  iconTxt: { color: '#fff', fontSize: 17 },
  fitBtn: { height: 38, borderRadius: 19, backgroundColor: 'rgba(0,0,0,0.5)', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 13 },
  fitTxt: { color: '#fff', fontSize: 13, fontWeight: '700' },

  // ‹/› channel-hop buttons — pushed toward the screen edges (a huge gap
  // between them) so they frame the picture like real player controls
  // instead of sitting in a cramped pair over the middle of it.
  centerControls: {
    position: 'absolute', top: 0, bottom: 0, left: 0, right: 0,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: IS_TV ? 64 : 46,
  },
  zapBtn: {
    width: IS_TV ? 76 : 66, height: IS_TV ? 76 : 66, borderRadius: IS_TV ? 38 : 33,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(8,12,18,0.66)', borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.55)',
    shadowColor: COLORS.gold, shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 0 }, elevation: 6,
  },
  // includeFontPadding:false strips Android's baseline padding — the ‹ ›
  // glyphs sat visibly off-center with the old lineHeight/negative-margin
  // hacks, which fought that hidden padding instead of removing it.
  zapIcon: { color: COLORS.gold, fontSize: IS_TV ? 34 : 30, fontWeight: '900', includeFontPadding: false, textAlign: 'center' },
  zapLabel: { color: 'rgba(255,255,255,0.85)', fontSize: IS_TV ? 10 : 9, fontWeight: '800', letterSpacing: 1, includeFontPadding: false, textAlign: 'center' },

  infoBar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 30, backgroundColor: 'rgba(0,0,0,0.0)' },
  infoRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 16,
    backgroundColor: 'rgba(8,12,18,0.82)', borderTopLeftRadius: 10, borderTopRightRadius: 10,
    paddingVertical: 10, paddingHorizontal: 14,
  },
  // Neutral translucent tile, not solid white — most channel logos are
  // transparent PNGs with white artwork, which vanished on a white square.
  // 2:1 wide (80×40): channel logos are mostly wordmarks, and a square tile
  // cropped/squeezed them — double width + resizeMode contain shows the full
  // artwork. Info bar only; list tiles stay square.
  chanLogo: { width: 80, height: 40, borderRadius: 8, backgroundColor: 'rgba(230,235,245,0.14)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)', padding: 3 },
  chanLogoPh: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,.1)' },
  chanName: { flex: 1, color: '#fff', fontSize: 16, fontWeight: '800' },
  infoRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  playingTag: { backgroundColor: 'rgba(53,194,107,.18)', borderWidth: 1, borderColor: 'rgba(53,194,107,.4)', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  playingText: { color: COLORS.green, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  qualityTag: { color: '#201500', backgroundColor: COLORS.gold, fontSize: 11, fontWeight: '900', borderRadius: 5, paddingHorizontal: 7, paddingVertical: 3, overflow: 'hidden' },
  resText: { color: 'rgba(255,255,255,.7)', fontSize: 12, fontWeight: '600' },
  recTag: { backgroundColor: 'rgba(240,82,75,.18)', borderWidth: 1, borderColor: 'rgba(240,82,75,.5)', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  recTagText: { color: COLORS.red, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  recToast: { position: 'absolute', top: 60, alignSelf: 'center', backgroundColor: 'rgba(20,24,32,.95)', borderWidth: 1, borderColor: 'rgba(255,255,255,.15)', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10 },
  recToastText: { color: '#fff', fontSize: 13, fontWeight: '700' },

  // Channel list overlay — opened by SELECT/OK (TV) or the ☰ icon (phone).
  chList: {
    position: 'absolute', right: 0, top: 0, bottom: 0, width: 340,
    backgroundColor: 'rgba(10,15,24,0.96)', borderLeftWidth: 1, borderLeftColor: 'rgba(255,192,31,0.25)',
  },
  chListHead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  chListTitle: { color: COLORS.gold, fontSize: 14, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase' },
  chListBody: { flex: 1 },
  chRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', paddingVertical: 8, paddingHorizontal: 10, height: 50,
  },
  chRowActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  chLogo: { width: 30, height: 30, borderRadius: 6, backgroundColor: 'rgba(230,235,245,0.14)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)', padding: 2 },
  chName: { flex: 1, color: '#fff', fontSize: 13, fontWeight: '600' },

  trackPanel: {
    position: 'absolute', right: 18, bottom: 18, width: 260, maxHeight: 320, backgroundColor: 'rgba(15,20,30,0.96)',
    borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,192,31,0.25)', overflow: 'hidden',
  },
  trackTabs: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.1)' },
  trackTabText: { color: COLORS.text2, fontSize: 12, fontWeight: '700' },
  trackTabTextActive: { color: COLORS.gold },
  trackPanelTitle: { flex: 1, textAlign: 'center', paddingVertical: 12, fontSize: 13 },
  trackClose: { paddingHorizontal: 14 },
  trackList: { maxHeight: 270 },
  trackItem: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: 10, paddingHorizontal: 12, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.05)',
  },
  trackItemActive: { backgroundColor: 'rgba(255,192,31,0.14)', borderWidth: 1, borderColor: 'rgba(255,192,31,0.4)' },
  trackItemText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  trackItemTextActive: { color: COLORS.gold, fontWeight: '800' },
  trackCheck: { color: COLORS.gold, fontSize: 14, fontWeight: '900' },
  trackEmpty: { color: COLORS.muted, textAlign: 'center', paddingVertical: 12, fontSize: 12 },

  subStyleLabel: { color: COLORS.muted, fontSize: 11, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 8 },
  subStyleRow: { flexDirection: 'row', gap: 8 },
  subStyleChip: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 9, backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  subStyleChipActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  subStyleChipText: { color: COLORS.text2, fontSize: 12.5, fontWeight: '700' },
  subStyleChipTextActive: { color: '#201500' },
});
