import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, Pressable, ScrollView, useWindowDimensions, BackHandler } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import { COLORS, USER_AGENT } from '../config';
import { useI18n } from '../i18n';
import * as Store from '../store';
import { IS_TV, useTVMediaKeys, useTVWake } from '../tv';
import TVFocusable from '../components/TVFocusable';
import { getSubtitleStyle, setSubtitleStyle, SIZE_OPTS, BG_OPTS } from '../subtitleStyle';

const AUTO_HIDE_MS = 8000;

// `id` isn't always populated (iOS), so fall back to language+label — good
// enough to tell tracks apart within one video's own track list.
function sameTrack(a, b) {
  if (!a || !b) return false;
  if (a.id != null && b.id != null) return a.id === b.id;
  return a.language === b.language && (a.label || '') === (b.label || '');
}

function fmtTime(s) {
  if (!s || !isFinite(s) || s < 0) return '0:00';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

export default function PlayerScreen({ route, navigation }) {
  const { url, name, kind, item, startPosition } = route.params;
  const { t } = useI18n();
  const { width: winW, height: winH } = useWindowDimensions();
  const isLive = kind === 'live';

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [playing, setPlaying] = useState(true);
  const [showControls, setShowControls] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [scrubFrac, setScrubFrac] = useState(null); // non-null while finger is on the seek bar
  const [audioTracks, setAudioTracks] = useState([]);
  const [subtitleTracks, setSubtitleTracks] = useState([]);
  // Currently-active tracks — without these the panel had no way to show which
  // language was actually selected, so reopening it after picking one always
  // looked like nothing had been chosen.
  const [curAudioTrack, setCurAudioTrack] = useState(null);
  const [curSubtitleTrack, setCurSubtitleTrack] = useState(null);
  const [trackPanel, setTrackPanel] = useState(null); // null | 'audio' | 'subs'
  const [subStyle, setSubStyle] = useState({ sizeScale: 1, background: 'semi' });
  const [subStylePanel, setSubStylePanel] = useState(false); // separate from trackPanel — its own button
  const [res, setRes] = useState(null); // { w, h } — for the quality badge
  const [fit, setFit] = useState('fill'); // default Stretch | 'contain' (Original) | 'cover' (Fill)
  // Bumped on EVERY user interaction so the auto-hide effect re-runs and
  // restarts its countdown. setShowControls(true) alone can't do that while
  // the controls are already visible (same value → no re-render → the old
  // timer keeps counting), which is why the menu vanished mid-seek: the 8s
  // started when the controls appeared, not from your last button press.
  const [uiTick, setUiTick] = useState(0);

  const startedSeek = useRef(false);
  const lastPos = useRef(0);
  const lastDur = useRef(0);
  const hideTimer = useRef(null);
  const barW = useRef(1);
  const scrubbing = useRef(false);
  // TV D-pad scrub state: the target position accumulated across LEFT/RIGHT
  // presses, committed to the player only after the presses stop (see seekBy).
  const pendingSeek = useRef(null);
  const commitTimer = useRef(null);
  const lastSaveT = useRef(0);
  const seekStreak = useRef({ n: 0, t: 0 }); // consecutive-press counter for seek acceleration

  // Same User-Agent as the Xtream API calls that fetched this URL in the
  // first place — some panels check it on the stream request too, not just
  // on player_api.php.
  // timeUpdateEventInterval defaults to 0, which means expo-video NEVER emits
  // 'timeUpdate' — so lastPos/lastDur stayed 0 forever, setResume() therefore
  // always CLEARED the record instead of saving one, and the movie/series
  // resume prompt never had anything to offer. This one line is why resume
  // "never worked" no matter how the prompt UI was rebuilt.
  const player = useVideoPlayer({ uri: url, headers: { 'User-Agent': USER_AGENT } }, (p) => { p.timeUpdateEventInterval = 1; p.play(); });

  useEffect(() => { getSubtitleStyle().then(setSubStyle); }, []);
  function applySubStyle(next) { setSubStyle(next); setSubtitleStyle(next); }

  useEffect(() => {
    const statusSub = player.addListener('statusChange', ({ status, error: err }) => {
      if (status === 'readyToPlay') {
        setLoading(false);
        setDuration(player.duration || 0);
        if (!startedSeek.current && startPosition && (kind === 'movie' || kind === 'episode')) {
          startedSeek.current = true;
          player.currentTime = startPosition;
        }
      }
      if (status === 'error') { setLoading(false); setError(err?.message || t('cantPlayStream')); }
    });
    const timeSub = player.addListener('timeUpdate', ({ currentTime: ct }) => {
      lastPos.current = ct;
      lastDur.current = player.duration || 0;
      // Don't fight the user's finger (scrubbing) or the D-pad's pending
      // scrub position (pendingSeek) — either would snap the knob back.
      if (!scrubbing.current && pendingSeek.current == null) setCurrentTime(ct);
      setDuration(player.duration || 0);
      // Checkpoint the resume position every ~10s of playback: the unmount
      // save alone was lost whenever the app was killed mid-watch (TV powered
      // off, app swiped away) — this makes resume survive any kind of exit.
      if ((kind === 'movie' || kind === 'episode') && item) {
        const now = Date.now();
        if (now - lastSaveT.current > 10000) {
          lastSaveT.current = now;
          Store.setResume(item, ct, player.duration || 0);
        }
      }
    });
    const playingSub = player.addListener('playingChange', ({ isPlaying }) => setPlaying(isPlaying));
    const audioSub = player.addListener('availableAudioTracksChange', ({ availableAudioTracks }) => setAudioTracks(availableAudioTracks || []));
    const subsSub = player.addListener('availableSubtitleTracksChange', ({ availableSubtitleTracks }) => setSubtitleTracks(availableSubtitleTracks || []));
    const audioChangeSub = player.addListener('audioTrackChange', ({ audioTrack }) => setCurAudioTrack(audioTrack || null));
    const subsChangeSub = player.addListener('subtitleTrackChange', ({ subtitleTrack }) => setCurSubtitleTrack(subtitleTrack || null));
    setCurAudioTrack(player.audioTrack || null);
    setCurSubtitleTrack(player.subtitleTrack || null);
    const readRes = () => {
      const tr = player.currentVideoTrack || (player.availableVideoTracks || [])[0];
      const size = tr?.size;
      if (size?.width && size?.height) setRes({ w: size.width, h: size.height });
    };
    const srcSub = player.addListener('sourceLoad', readRes);
    const vidSub = player.addListener('videoTrackChange', readRes);
    return () => {
      statusSub.remove();
      timeSub.remove();
      playingSub.remove();
      audioSub.remove();
      subsSub.remove();
      audioChangeSub.remove();
      subsChangeSub.remove();
      srcSub.remove();
      vidSub.remove();
      clearTimeout(commitTimer.current);
      // Persist resume position for movies and series episodes (live has no
      // meaningful resume — it's, well, live).
      if ((kind === 'movie' || kind === 'episode') && item) Store.setResume(item, lastPos.current, lastDur.current);
    };
  }, [player]);

  useEffect(() => {
    clearTimeout(hideTimer.current);
    if (showControls && !trackPanel && !subStylePanel) hideTimer.current = setTimeout(() => setShowControls(false), AUTO_HIDE_MS);
    return () => clearTimeout(hideTimer.current);
    // uiTick makes every bumpControls() restart the countdown — the hide
    // timer always measures 8s from the LAST interaction, never the first.
  }, [showControls, trackPanel, subStylePanel, uiTick]);

  function bumpControls() { setShowControls(true); setUiTick((n) => n + 1); }

  // Hardware BACK: an open overlay (subtitle style / audio / subtitles panel)
  // closes FIRST — this screen had no back handler at all, so BACK always
  // popped the whole player even with a menu open. With no overlay up, BACK
  // falls through to navigation and leaves the player as before.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (subStylePanel) { setSubStylePanel(false); bumpControls(); return true; }
      if (trackPanel) { setTrackPanel(null); bumpControls(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [subStylePanel, trackPanel]);

  function togglePlay() {
    if (player.playing) player.pause(); else player.play();
    bumpControls();
  }

  function selectAudioTrack(track) { player.audioTrack = track; setCurAudioTrack(track); setTrackPanel(null); bumpControls(); }
  function selectSubtitleTrack(track) { player.subtitleTrack = track; setCurSubtitleTrack(track); setTrackPanel(null); bumpControls(); }
  function cycleFit() { setFit((f) => (f === 'contain' ? 'cover' : f === 'cover' ? 'fill' : 'contain')); bumpControls(); }

  const fitLabel = fit === 'contain' ? t('fitOriginal') : fit === 'cover' ? t('fitFill') : t('fitStretch');
  const quality = res ? (res.h >= 2000 ? '4K' : res.h >= 1080 ? 'FHD' : res.h >= 700 ? 'HD' : 'SD') : null;

  // ── Touch: draggable / tappable seek bar (phone) ──
  function fracFromEvent(e) {
    const x = e.nativeEvent.locationX;
    return Math.max(0, Math.min(1, x / (barW.current || 1)));
  }
  function onSeekStart(e) {
    if (isLive || !duration) return;
    scrubbing.current = true;
    setScrubFrac(fracFromEvent(e));
    bumpControls();
  }
  function onSeekMove(e) {
    if (!scrubbing.current) return;
    setScrubFrac(fracFromEvent(e));
    bumpControls();
  }
  function onSeekEnd(e) {
    if (!scrubbing.current) return;
    const frac = fracFromEvent(e);
    scrubbing.current = false;
    setScrubFrac(null);
    const target = frac * (duration || 0);
    player.currentTime = target;
    setCurrentTime(target);
    bumpControls();
  }

  // ── TV: D-pad seek (no drag gesture exists on a remote) ──
  // Accumulate-then-commit: every LEFT/RIGHT press (and Android's native key
  // REPEAT while the button is held) just moves a pending target — the knob
  // and time label respond instantly — and the actual player seek runs ONCE,
  // 450ms after the presses stop. Seeking the player on every press was why
  // holding the button "didn't work": each repeat kicked off a fresh (slow)
  // pipeline flush, and the player never caught up with the key events.
  function seekBy(deltaSec) {
    if (isLive || !duration) return;
    // Acceleration: rapid taps or a HELD button (Android auto-repeats the
    // key-down while held) build a streak; the step grows 10s → 30s → 60s so
    // crossing a two-hour movie doesn't take a hundred presses, while a
    // single tap still moves exactly one small step.
    const now = Date.now();
    if (now - seekStreak.current.t < 700) seekStreak.current.n += 1;
    else seekStreak.current.n = 0;
    seekStreak.current.t = now;
    const mult = seekStreak.current.n >= 12 ? 6 : seekStreak.current.n >= 5 ? 3 : 1;
    const base = pendingSeek.current != null ? pendingSeek.current : (player.currentTime || 0);
    const target = Math.max(0, Math.min(duration, base + deltaSec * mult));
    pendingSeek.current = target;
    setCurrentTime(target);
    bumpControls();
    clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      if (pendingSeek.current != null) {
        player.currentTime = pendingSeek.current;
        pendingSeek.current = null;
      }
    }, 450);
  }
  // Dedicated media keys (⏪/⏩/⏯ buttons on remotes that have them) — these
  // never conflict with D-pad focus navigation, so they stay armed always.
  useTVMediaKeys({ enabled: !isLive && !error, onSeekBy: seekBy, onTogglePlay: togglePlay });
  // While the controls are hidden, ANY key brings them back on boxes whose
  // TVEventHandler delivers key events. Boxes that don't are covered by the
  // invisible focusable wake layer rendered below — OK on it is a plain
  // native press, which works on every device.
  useTVWake({ enabled: IS_TV && !showControls && !error && !trackPanel && !subStylePanel, onWake: bumpControls });

  const shownFrac = scrubFrac !== null ? scrubFrac : (duration ? Math.min(1, currentTime / duration) : 0);
  const shownTime = scrubFrac !== null ? scrubFrac * (duration || 0) : currentTime;

  return (
    <View style={styles.wrap}>
      <VideoView player={player} style={StyleSheet.absoluteFill} contentFit={fit} nativeControls={false} subtitleStyle={subStyle} />

      {/* Tap-catcher ABOVE the video — tapping empty space toggles the controls.
          On TV it must be excluded from D-pad focus entirely: an invisible
          full-screen focusable was stealing focus from the real controls
          (focus "stuck", seek bar unreachable), and OK presses on it toggled
          the controls unpredictably. TV shows/hides via useTVWake instead. */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => setShowControls((v) => !v)}
        focusable={false}
        isTVSelectable={false}
      />

      {/* TV wake layer — mounted ONLY while the controls are hidden. With the
          controls unmounted there'd be nothing focusable left, so remote
          presses went nowhere ("app looks frozen"). This invisible layer takes
          focus and OK on it is a plain native press that shows the controls —
          works on every box, no TVEventHandler needed. It unmounts as soon as
          the controls appear, so it can never steal focus from real buttons. */}
      {IS_TV && !showControls && !error && !trackPanel && !subStylePanel ? (
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={bumpControls}
          hasTVPreferredFocus
          focusable
          isTVSelectable
        />
      ) : null}

      {loading && !error ? (
        <View style={[styles.center, { width: winW, height: winH }]} pointerEvents="none">
          <ActivityIndicator color={COLORS.gold} size="large" />
        </View>
      ) : null}
      {error ? <View style={[styles.center, { width: winW, height: winH }]}><Text style={styles.error}>{error}</Text></View> : null}

      {showControls && !error && !trackPanel && !subStylePanel ? (
        <>
          {/* Top bar — title + quality badge + aspect + close */}
          <View style={styles.topBar}>
            <Text style={styles.nameText} numberOfLines={1}>{name}{isLive ? ' · LIVE' : ''}</Text>
            {quality ? <Text style={styles.qualityTag}>{quality}</Text> : null}
            <TVFocusable style={styles.fitBtn} onPress={cycleFit}>
              <Text style={styles.fitTxt}>{`▭ ${fitLabel}`}</Text>
            </TVFocusable>
            <TVFocusable style={styles.closeBtn} onPress={() => navigation.goBack()}>
              <Text style={styles.closeText}>✕</Text>
            </TVFocusable>
          </View>

          {/* Bottom controls — seek bar for VOD, never for live.
              The bar itself is touch-only (drag/tap on phone; on TV it's a
              pure progress display). TV seeking is done with the focusable
              ⏪/⏩ buttons below: native D-pad focus + OK press works on every
              Android TV box, unlike TVEventHandler key events, which some
              devices never deliver — that's why "focus the bar and press
              LEFT/RIGHT" could never work on those boxes. */}
          <View style={styles.bottomBar}>
            {!isLive ? (
              <View style={styles.seekRow}>
                <Text style={styles.timeText}>{fmtTime(shownTime)}</Text>
                <View
                  style={styles.seekTouch}
                  onLayout={(e) => { barW.current = e.nativeEvent.layout.width; }}
                  onStartShouldSetResponder={() => true}
                  onMoveShouldSetResponder={() => true}
                  onResponderGrant={onSeekStart}
                  onResponderMove={onSeekMove}
                  onResponderRelease={onSeekEnd}
                  onResponderTerminate={onSeekEnd}
                >
                  <View style={styles.seekTrack}>
                    <View style={[styles.seekFill, { width: `${shownFrac * 100}%` }]} />
                  </View>
                  <View style={[styles.seekKnob, { left: `${shownFrac * 100}%` }]} />
                </View>
                <Text style={styles.timeText}>{fmtTime(duration)}</Text>
              </View>
            ) : null}

            <View style={styles.controlsRow}>
              {/* TV-only seek buttons. Each OK press steps 10s; rapid repeated
                  presses accelerate (seekBy's streak: 10s → 30s → 60s), and
                  the accumulate-then-commit logic means the player seeks once
                  when the presses stop — crossing a movie takes seconds. */}
              {IS_TV && !isLive ? (
                <TVFocusable style={styles.ctrlBtn} onPress={() => seekBy(-10)}>
                  <Text style={styles.ctrlIcon}>⏪ 10</Text>
                </TVFocusable>
              ) : null}

              {/* Play holds initial focus on TV: controls appear → OK
                  immediately play/pauses, LEFT reaches rewind, RIGHT reaches
                  forward, no hunting. */}
              <TVFocusable style={[styles.ctrlBtn, styles.playBtn]} onPress={togglePlay} hasTVPreferredFocus>
                <Text style={styles.ctrlIconBig}>{playing ? '⏸' : '▶'}</Text>
              </TVFocusable>

              {IS_TV && !isLive ? (
                <TVFocusable style={styles.ctrlBtn} onPress={() => seekBy(10)}>
                  <Text style={styles.ctrlIcon}>10 ⏩</Text>
                </TVFocusable>
              ) : null}

              <TVFocusable style={styles.ctrlBtn} onPress={() => setTrackPanel('audio')}>
                <Text style={styles.ctrlIcon}>{`🔉 ${t('audio')}`}</Text>
              </TVFocusable>
              <TVFocusable style={styles.ctrlBtn} onPress={() => setTrackPanel('subs')}>
                <Text style={styles.ctrlIcon}>{`💬 ${t('subtitles')}`}</Text>
              </TVFocusable>
              {/* A separate button from Subtitles on purpose — this controls
                  HOW subtitles look (size/background), not WHICH track plays. */}
              <TVFocusable style={styles.ctrlBtn} onPress={() => setSubStylePanel(true)}>
                <Text style={styles.ctrlIcon}>{`🔤 ${t('subtitleStyle')}`}</Text>
              </TVFocusable>
            </View>
          </View>
        </>
      ) : null}

      {subStylePanel ? (
        <View style={styles.trackPanel}>
          <View style={styles.trackTabs}>
            <Text style={[styles.trackTabText, styles.trackTabTextActive, { flex: 1, textAlign: 'center', paddingVertical: 12 }]}>{t('subtitleStyle')}</Text>
            <TVFocusable onPress={() => { setSubStylePanel(false); bumpControls(); }} style={styles.trackClose}>
              <Text style={{ color: '#fff', fontSize: 16 }}>✕</Text>
            </TVFocusable>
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
            {/* Live sample so the choice is visible without leaving the panel. */}
            <View style={styles.subPreviewBox}>
              <Text
                style={[
                  styles.subPreviewText,
                  { fontSize: 15 * subStyle.sizeScale },
                  subStyle.background !== 'none' && {
                    backgroundColor: subStyle.background === 'solid' ? 'rgba(0,0,0,0.9)' : 'rgba(0,0,0,0.55)',
                  },
                ]}
              >
                {t('subtitles')}
              </Text>
            </View>
          </View>
        </View>
      ) : null}

      {trackPanel ? (
        <View style={styles.trackPanel}>
          <View style={styles.trackTabs}>
            <TVFocusable onPress={() => setTrackPanel('audio')} style={[styles.trackTab, trackPanel === 'audio' && styles.trackTabActive]} hasTVPreferredFocus>
              <Text style={[styles.trackTabText, trackPanel === 'audio' && styles.trackTabTextActive]}>{t('audio')}</Text>
            </TVFocusable>
            <TVFocusable onPress={() => setTrackPanel('subs')} style={[styles.trackTab, trackPanel === 'subs' && styles.trackTabActive]}>
              <Text style={[styles.trackTabText, trackPanel === 'subs' && styles.trackTabTextActive]}>{`💬 ${t('subtitles')}`}</Text>
            </TVFocusable>
            <TVFocusable onPress={() => { setTrackPanel(null); bumpControls(); }} style={styles.trackClose}>
              <Text style={{ color: '#fff', fontSize: 16 }}>✕</Text>
            </TVFocusable>
          </View>
          <ScrollView style={styles.trackList} contentContainerStyle={{ padding: 10, gap: 6 }} showsVerticalScrollIndicator={false}>
            {trackPanel === 'audio' ? (
              audioTracks.length ? audioTracks.map((tr, i) => {
                const active = sameTrack(tr, curAudioTrack);
                return (
                  <TVFocusable key={tr.id || i} style={[styles.trackItem, active && styles.trackItemActive]} onPress={() => selectAudioTrack(tr)}>
                    <Text style={[styles.trackItemText, active && styles.trackItemTextActive]}>{tr.label || tr.language || `Track ${i + 1}`}</Text>
                    {active ? <Text style={styles.trackCheck}>✓</Text> : null}
                  </TVFocusable>
                );
              }) : <Text style={styles.trackEmpty}>—</Text>
            ) : (
              <>
                <TVFocusable style={[styles.trackItem, !curSubtitleTrack && styles.trackItemActive]} onPress={() => selectSubtitleTrack(null)}>
                  <Text style={[styles.trackItemText, !curSubtitleTrack && styles.trackItemTextActive]}>{t('off')}</Text>
                  {!curSubtitleTrack ? <Text style={styles.trackCheck}>✓</Text> : null}
                </TVFocusable>
                {subtitleTracks.map((tr, i) => {
                  const active = sameTrack(tr, curSubtitleTrack);
                  return (
                    <TVFocusable key={tr.id || i} style={[styles.trackItem, active && styles.trackItemActive]} onPress={() => selectSubtitleTrack(tr)}>
                      <Text style={[styles.trackItemText, active && styles.trackItemTextActive]}>{tr.label || tr.language || `Track ${i + 1}`}</Text>
                      {active ? <Text style={styles.trackCheck}>✓</Text> : null}
                    </TVFocusable>
                  );
                })}
              </>
            )}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#000' },
  center: { position: 'absolute', top: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  error: { color: COLORS.red, fontSize: 15, fontWeight: '600', textAlign: 'center', paddingHorizontal: 30 },

  // TV pads harder on every screen edge: TVs overscan (crop) the picture
  // border, which is what clipped the corner buttons and time labels.
  topBar: {
    position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center',
    paddingTop: IS_TV ? 24 : 16, paddingHorizontal: IS_TV ? 44 : 18, paddingBottom: 34,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  nameText: { flex: 1, color: '#fff', fontSize: 14, fontWeight: '800', marginRight: 12 },
  qualityTag: { color: '#201500', backgroundColor: COLORS.gold, fontSize: 11, fontWeight: '900', borderRadius: 5, paddingHorizontal: 7, paddingVertical: 3, overflow: 'hidden', marginRight: 10 },
  fitBtn: {
    height: IS_TV ? 40 : 34, borderRadius: IS_TV ? 20 : 17, backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: IS_TV ? 15 : 12, marginRight: 10,
  },
  fitTxt: { color: '#fff', fontSize: IS_TV ? 14 : 12.5, fontWeight: '700' },
  closeBtn: {
    width: IS_TV ? 40 : 34, height: IS_TV ? 40 : 34, borderRadius: IS_TV ? 20 : 17,
    backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center',
  },
  closeText: { color: '#fff', fontSize: IS_TV ? 18 : 16 },

  bottomBar: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    paddingHorizontal: IS_TV ? 44 : 18, paddingBottom: IS_TV ? 26 : 14, paddingTop: 34,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  seekRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10, borderRadius: 12, paddingVertical: 4, paddingHorizontal: 8 },
  timeText: { color: '#fff', fontSize: IS_TV ? 13 : 11, fontWeight: '700', minWidth: IS_TV ? 62 : 44, textAlign: 'center', fontVariant: ['tabular-nums'] },
  seekTouch: { flex: 1, height: IS_TV ? 34 : 30, justifyContent: 'center' },
  seekTrack: { height: IS_TV ? 6 : 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.22)', overflow: 'hidden' },
  seekFill: { height: '100%', backgroundColor: COLORS.gold },
  seekKnob: {
    position: 'absolute', top: '50%', width: IS_TV ? 16 : 14, height: IS_TV ? 16 : 14, borderRadius: IS_TV ? 8 : 7, backgroundColor: COLORS.gold,
    marginTop: IS_TV ? -8 : -7, marginLeft: IS_TV ? -8 : -7, shadowColor: COLORS.gold, shadowOpacity: 0.6, shadowRadius: 6, elevation: 3,
  },
  controlsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: IS_TV ? 14 : 10 },
  ctrlBtn: {
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: IS_TV ? 18 : 14, paddingVertical: IS_TV ? 12 : 9,
    borderRadius: IS_TV ? 12 : 10, backgroundColor: 'rgba(255,255,255,0.12)', minWidth: IS_TV ? 56 : undefined,
  },
  playBtn: { backgroundColor: COLORS.gold, paddingHorizontal: IS_TV ? 26 : 20 },
  ctrlIcon: { color: '#fff', fontSize: IS_TV ? 14.5 : 13, fontWeight: '700' },
  ctrlIconBig: { color: '#201500', fontSize: IS_TV ? 20 : 17, fontWeight: '900' },

  trackPanel: {
    position: 'absolute', right: 18, bottom: 18, width: 260, maxHeight: 300, backgroundColor: 'rgba(15,20,30,0.96)',
    borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,192,31,0.25)', overflow: 'hidden',
  },
  trackTabs: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.1)' },
  trackTab: { flex: 1, paddingVertical: 12, alignItems: 'center' },
  trackTabActive: { borderBottomWidth: 2, borderBottomColor: COLORS.gold },
  trackTabText: { color: COLORS.text2, fontSize: 12, fontWeight: '700' },
  trackTabTextActive: { color: COLORS.gold },
  trackClose: { paddingHorizontal: 14 },
  trackList: { maxHeight: 230 },
  trackItem: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: 10, paddingHorizontal: 12, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.05)',
  },
  // The currently-active track — this is the fix: previously nothing showed
  // which language was selected, so reopening the panel looked like your
  // choice hadn't been remembered when it had been all along.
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
  subPreviewBox: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#000', borderRadius: 10, paddingVertical: 20, marginTop: 2 },
  subPreviewText: { color: '#fff', fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 4, overflow: 'hidden' },
});
