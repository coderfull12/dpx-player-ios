import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, Pressable, ScrollView, Image, useWindowDimensions, BackHandler } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import { VLCPlayer } from 'react-native-vlc-media-player';
import { COLORS, USER_AGENT } from '../config';
import { useI18n } from '../i18n';
import * as Store from '../store';
import * as Xtream from '../xtream';
import { IS_TV, useTVMediaKeys, useTVWake } from '../tv';
import { IS_VLC } from '../video/LiveVideoView';
import TVFocusable from '../components/TVFocusable';
import CloseX from '../components/CloseX';
import { getSubtitleStyle, getCachedSubtitleStyle, setSubtitleStyle, SIZE_OPTS, BG_OPTS, vlcSubtitleInitOptions } from '../subtitleStyle';

const AUTO_HIDE_MS = 8000;

// Modern speed-tier seeking (replaces the old flat "⏪10 / 10⏩" step
// buttons): each consecutive press within the streak window escalates to
// the next tier, same idea as Netflix/YouTube TV's seek acceleration. The
// label is what shows in the on-screen speed pill; `mult` scales the base
// 10s-per-press jump so the actual seek distance escalates with it.
const SEEK_TIERS = [
  { mult: 1, label: '2x' },
  { mult: 2, label: '4x' },
  { mult: 4, label: '6x' },
  { mult: 6, label: '8x' },
];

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

const NEXT_EP_COUNTDOWN_SEC = 15;

export default function PlayerScreen({ route, navigation }) {
  const {
    url, name, kind, item, startPosition, durationSec,
    // Only present for series episodes — see SeriesDetailScreen's
    // goPlayEpisode. Lets this screen offer "Play Next Episode" itself when
    // one finishes, chaining down the rest of the season via
    // navigation.replace without ever going back through SeriesDetailScreen.
    seriesEpisodes, seriesEpIndex, seriesId, seriesName, seriesSeason,
  } = route.params;
  const { t } = useI18n();
  const { width: winW, height: winH } = useWindowDimensions();
  const isLive = kind === 'live';
  const nextEp = kind === 'episode' && seriesEpisodes && seriesEpIndex != null
    ? (seriesEpisodes[seriesEpIndex + 1] || null)
    : null;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [playing, setPlaying] = useState(true);
  // Tracks whether the USER wants playback running (only ever changed by
  // togglePlay) — separate from `playing`, which mirrors whatever VLC last
  // reported. libVLC can drop into a Paused state on its own with no user
  // action behind it, most often on raw .ts catch-up/timeshift streams
  // (a stall/discontinuity right at the archive's start, before the
  // subtitle/audio tracks even settle). When that happens `onVlcPaused`
  // checks this ref: if the user never asked to pause, it's not a real
  // pause — push back with an immediate resume instead of freezing there.
  const wantPlayingRef = useRef(true);
  // Mirrors VLC's ACTUAL last-reported play state (set from onVlcPlaying /
  // onVlcPaused). ensurePlaying() reads this to know when to stop nudging.
  const playingRef = useRef(true);
  const [showControls, setShowControls] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  // Seeded from the EPG for catch-up (durationSec): raw .ts timeshift
  // streams expose no duration metadata of their own, so without this the
  // bar sat at 0:00/0:00 even while playing fine. The engine's own value
  // (when it has one) still wins — every setDuration site below only writes
  // truthy values, so a real duration replaces this and a missing one never
  // clobbers it back to 0.
  const [duration, setDuration] = useState(durationSec || 0);
  const [scrubFrac, setScrubFrac] = useState(null); // non-null while finger is on the seek bar
  const [audioTracks, setAudioTracks] = useState([]);
  const [subtitleTracks, setSubtitleTracks] = useState([]);
  // Currently-active tracks — without these the panel had no way to show which
  // language was actually selected, so reopening it after picking one always
  // looked like nothing had been chosen.
  const [curAudioTrack, setCurAudioTrack] = useState(null);
  const [curSubtitleTrack, setCurSubtitleTrack] = useState(null);
  const [trackPanel, setTrackPanel] = useState(null); // null | 'audio' | 'subs'
  // Seeded from the synchronous cache, NOT the default: on iOS the style is
  // baked into the VLC init options, so starting with a wrong value and
  // correcting it after the async storage read meant a full stream reload
  // right after every open (see subtitleStyle.js).
  const [subStyle, setSubStyle] = useState(getCachedSubtitleStyle());
  const [subStylePanel, setSubStylePanel] = useState(false); // separate from trackPanel — its own button
  const [res, setRes] = useState(null); // { w, h } — for the quality badge
  const [fit, setFit] = useState('fill'); // default Stretch | 'contain' (Original) | 'cover' (Fill)
  // See LiveVideoView.js for the full explanation: react-native-vlc-media-
  // player's iOS module never wires up `resizeMode` at all, so Stretch/Fill/
  // Original are built from the one resize lever it DOES export —
  // videoAspectRatio. Computed here (not just at render time near the JSX)
  // so onVlcLoad's delayed enforcement below can read it from a ref.
  const vlcAspectRatio = IS_VLC && fit === 'fill' && winW && winH ? `${Math.round(winW)}:${Math.round(winH)}` : undefined;
  const aspectRef = useRef(vlcAspectRatio);
  aspectRef.current = vlcAspectRatio;
  const aspectEnforceTimer = useRef(null);
  useEffect(() => () => clearTimeout(aspectEnforceTimer.current), []);
  // Covers pressing the fit button while an already-loaded video is
  // playing — no new onVlcLoad fires then, so the delayed re-assert in
  // onVlcLoad never runs. A single immediate set isn't reliable on its own
  // even here (confirmed by cycling modes repeatedly without a reload:
  // Stretch would silently stop taking effect after a few toggles) — libVLC
  // can drop a videoAspectRatio change made while already playing, not just
  // right after the player is first created. Sending it again a beat later
  // catches whatever it's still settling right after the change.
  useEffect(() => {
    if (!IS_VLC) return;
    const val = vlcAspectRatio || null;
    vlcRef.current?.setNativeProps({ videoAspectRatio: val });
    const retry = setTimeout(() => {
      vlcRef.current?.setNativeProps({ videoAspectRatio: val });
    }, 400);
    return () => clearTimeout(retry);
  }, [vlcAspectRatio]);
  // { dir: 1 | -1, label: '2x'|'4x'|'6x'|'8x' } while actively seeking, else
  // null — drives the big center speed-pill overlay.
  const [seekIndicator, setSeekIndicator] = useState(null);
  // True once this episode has played to the end and there's a next one to
  // offer. Separate from `error`/`trackPanel` etc. — it's its own overlay.
  const [showNextEp, setShowNextEp] = useState(false);
  const [nextEpCountdown, setNextEpCountdown] = useState(NEXT_EP_COUNTDOWN_SEC);
  // Bumped on EVERY user interaction so the auto-hide effect re-runs and
  // restarts its countdown. setShowControls(true) alone can't do that while
  // the controls are already visible (same value → no re-render → the old
  // timer keeps counting), which is why the menu vanished mid-seek: the 8s
  // started when the controls appeared, not from your last button press.
  const [uiTick, setUiTick] = useState(0);

  // Imperative handle to the VLC view (iOS) — seek/audioTrack/textTrack are
  // driven through this via setNativeProps (see seekPlayerTo/selectAudioTrack/
  // selectSubtitleTrack) instead of as controlled JSX props. Controlled props
  // go through React's normal reconciliation on every render alongside
  // `source` — setNativeProps talks to the already-mounted native view
  // directly, bypassing that entirely, so there's no path left for a track
  // pick or a seek to ever accidentally touch `source` and reload the stream.
  const vlcRef = useRef(null);
  // Resilient "keep it playing" for VLC (iOS). A single one-shot resume()
  // can be silently DROPPED if it lands while the player is still
  // mid-transition — finishing a seek, or a just-reloaded player (subtitle
  // style change) still warming up. That dropped resume is exactly why a
  // scrub or a style change "sometimes" left the video paused until you
  // tapped play yourself: onVlcPaused fired once, its lone resume missed,
  // and nothing retried (VLC stays paused → no new event → no second
  // chance). This fires the resume several times over ~1.3s instead,
  // bailing the instant VLC actually reports playing (playingRef) or the
  // user genuinely wants it paused (wantPlayingRef). resume() on an
  // already-playing player is a harmless no-op, so the extra nudges are
  // safe.
  const ensureTimers = useRef([]);
  function clearEnsure() { ensureTimers.current.forEach(clearTimeout); ensureTimers.current = []; }
  function ensurePlaying() {
    if (!IS_VLC) return;
    clearEnsure();
    [0, 200, 450, 800, 1300].forEach((ms) => {
      const id = setTimeout(() => {
        if (!wantPlayingRef.current || playingRef.current) return;
        vlcRef.current?.resume(true);
      }, ms);
      ensureTimers.current.push(id);
    });
  }
  const startedSeek = useRef(false);
  // POSITION (not id, not name) of the user's chosen tracks — the one thing
  // that's actually deterministic for the same file re-parsed after a
  // style-change reload. VLC track ids are only valid within one player
  // instance's lifetime, and names are frequently empty/generic on
  // [MULTI-SUB]-style releases (two different language tracks can share the
  // same non-descriptive name, causing a name-match to silently land on the
  // WRONG language) — libVLC enumerates a given container's tracks in the
  // same declared order every time, so "the Nth subtitle track" reliably
  // means the same actual stream both before and after the reload.
  const curAudioTrackIndexRef = useRef(0);
  const curSubtitleTrackIndexRef = useRef(-1); // -1 = off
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
  const indicatorTimer = useRef(null); // lingers a bit longer than commitTimer so the speed pill doesn't flicker between rapid presses

  // Same User-Agent as the Xtream API calls that fetched this URL in the
  // first place — some panels check it on the stream request too, not just
  // on player_api.php.
  // timeUpdateEventInterval defaults to 0, which means expo-video NEVER emits
  // 'timeUpdate' — so lastPos/lastDur stayed 0 forever, setResume() therefore
  // always CLEARED the record instead of saving one, and the movie/series
  // resume prompt never had anything to offer. This one line is why resume
  // "never worked" no matter how the prompt UI was rebuilt.
  //
  // iOS plays through VLC instead (see IS_VLC below) — expo-video is fed
  // `null` there so it never actually opens a native AVPlayer for a source
  // it won't be used to render, and this screen's actual playback state
  // (currentTime/duration/playing/etc.) is driven by VLCPlayer's own
  // callbacks in the parallel effect further down.
  const player = useVideoPlayer(IS_VLC ? null : { uri: url, headers: { 'User-Agent': USER_AGENT } }, (p) => { if (!IS_VLC) { p.timeUpdateEventInterval = 1; p.play(); } });

  useEffect(() => { getSubtitleStyle().then(setSubStyle); }, []);
  // VLC (iOS) has no live style setter — a style change re-creates the
  // player (see the `source` prop below), which would otherwise restart the
  // video from 0:00. Stash the current position here so onVlcLoad can jump
  // straight back to it once the reloaded stream is ready.
  const pendingStyleResume = useRef(null);

  // Freeze-frame cover for the style reload (iOS/VLC only). Recreating the
  // player unavoidably blanks its surface for a moment; instead of letting
  // the user see that black flash, grab the current video frame via VLC's
  // native snapshot right before swapping the style, show it as a still
  // image OVER the player, and drop it once playback has genuinely resumed
  // near the saved position — so all the user perceives is the picture
  // holding still briefly with their new subtitle style applied.
  const [styleFreeze, setStyleFreeze] = useState(null); // file uri | null
  const styleFreezeOn = useRef(false);
  const freezeTarget = useRef(0);
  const styleFreezeTimer = useRef(null);
  const styleFallbackTimer = useRef(null);
  // Style change waiting for its snapshot to come back (onVlcSnapshot).
  const pendingStyleNext = useRef(null);
  function clearStyleFreeze() {
    styleFreezeOn.current = false;
    clearTimeout(styleFreezeTimer.current);
    setStyleFreeze(null);
  }
  function commitStyle(next) { setSubStyle(next); setSubtitleStyle(next); }
  function applySubStyle(next) {
    if (IS_VLC && !isLive) {
      const pos = lastPos.current || currentTime;
      pendingStyleResume.current = pos;
      freezeTarget.current = pos;
      pendingStyleNext.current = next;
      // The path is resolved NATIVELY: "$TMP/…" maps to the app's temp dir
      // inside the patched snapshot method, and the resolved absolute path
      // comes back via onVlcSnapshot below. (JS deliberately has no
      // filesystem dependency for this — adding expo-file-system just to
      // learn a writable directory broke app launch outright with a Swift
      // ABI mismatch against ExpoModulesCore.) Unique filename per change —
      // RN's Image caches by uri, and reusing one name could show a stale
      // frame from an earlier style change.
      vlcRef.current?.snapshot(`$TMP/dpx-style-freeze-${Date.now()}.jpg`);
      // If the snapshot event never arrives (old native build, snapshot
      // failure), don't leave the style change hanging — apply it plain
      // after a beat, accepting the brief black like before.
      clearTimeout(styleFallbackTimer.current);
      styleFallbackTimer.current = setTimeout(() => {
        if (pendingStyleNext.current) { const n = pendingStyleNext.current; pendingStyleNext.current = null; commitStyle(n); }
      }, 400);
      return;
    }
    commitStyle(next);
  }
  // Snapshot saved → raise the cover, then swap the style underneath it.
  function onVlcSnapshot(e) {
    const next = pendingStyleNext.current;
    if (!next) return; // not ours (no style change in flight)
    pendingStyleNext.current = null;
    clearTimeout(styleFallbackTimer.current);
    if (!e?.success || !e?.path) { commitStyle(next); return; }
    const uri = `file://${e.path}`;
    clearTimeout(styleFreezeTimer.current);
    // VLC writes the file asynchronously after the call — give it a moment
    // to land on disk before showing it.
    styleFreezeTimer.current = setTimeout(() => {
      styleFreezeOn.current = true;
      setStyleFreeze(uri);
      commitStyle(next);
      // Failsafe: never leave the cover stuck if the reload goes wrong.
      styleFreezeTimer.current = setTimeout(clearStyleFreeze, 6000);
    }, 150);
  }
  useEffect(() => () => { clearTimeout(styleFreezeTimer.current); clearTimeout(styleFallbackTimer.current); }, []);

  // Memoized so this object keeps the SAME reference across renders that
  // don't actually change url/subStyle — an inline `source={{...}}` literal
  // is a brand new object every render, and VLCPlayer's native setSource
  // (iOS) unconditionally tears down and recreates the player + restarts
  // playback from 0 every time it's called, with no dedup of its own. That
  // was firing on every re-render (audio/subtitle track picks, every seek,
  // even plain progress ticks), which is why selecting a track or dragging
  // the seek bar looked like it restarted the video — this was never
  // actually about tracks or seeking, it was ANY state update re-creating
  // this prop. Only `url` and the style VALUES should ever trigger a real
  // reload — deps are subStyle's scalars, not the object, since a fresh
  // object identity with the same contents (the async storage read
  // re-confirming the cached value) must not count as a change.
  const vlcSource = useMemo(
    () => ({ uri: url, initOptions: [`--http-user-agent=${USER_AGENT}`, ...vlcSubtitleInitOptions(subStyle)] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [url, subStyle.sizeScale, subStyle.background]
  );

  // ── iOS/VLC: drives the exact same state (loading/duration/currentTime/
  // playing/error/resume-save/next-episode/tracks) the Android effect below
  // drives from expo-video's events — everything downstream (the JSX, seek
  // bar, track panel) reads that shared state, not the engine directly, so it
  // doesn't need to know which platform it's on. VLC's actual track SWITCHING
  // happens imperatively via vlcRef.setNativeProps — see selectAudioTrack.
  function onVlcLoad(info) {
    setLoading(false);
    if (info?.duration) setDuration(info.duration / 1000);
    // Source pixel size, needed by the "cover" fit mode below (see the
    // render block) — the same role LiveVideoView.js's local videoSize
    // state plays for the live screen, just sourced from `res` here since
    // this screen already had it for the quality badge.
    const vsz = info?.videoSize;
    if (vsz?.width && vsz?.height) setRes({ w: vsz.width, h: vsz.height });
    // VLC reports tracks as [{id, name}] and always includes an id:-1
    // "Disable" entry in each list — drop it (audio is never "off", and
    // subtitles get their own explicit Off row in the panel that maps to -1).
    const aud = (info?.audioTracks || []).filter((tr) => tr.id !== -1);
    const sub = (info?.textTracks || []).filter((tr) => tr.id !== -1);
    setAudioTracks(aud);
    setSubtitleTracks(sub);
    // Default selection: first audio track, subtitles off.
    setCurAudioTrack((prev) => prev || aud[0] || null);
    // ENFORCE that selection natively — libVLC auto-enables the first
    // subtitle track the moment it discovers a stream's tracks (nothing set
    // earlier could stick), and after a style reload the player is a
    // brand-new instance that needs the user's tracks restored. BUT doing
    // this immediately, synchronously with onLoad, was itself an earlier bug:
    // forcing a track switch that early — right as a freshly reloaded player
    // is only just starting to output frames — can make libVLC reopen/
    // re-sync its demuxer, which threw away the subtitle selection AND reset
    // playback to 0:00. Fixed by waiting a beat so the player has genuinely
    // settled first (same reasoning as ensurePlaying's retry delays).
    //
    // Matching the OLD selection against the NEW track list by id or name
    // both turned out unreliable: id is only valid within one player
    // instance's lifetime, and [MULTI-SUB]-style releases frequently give
    // multiple different-language tracks the same empty/generic name, so a
    // name match can land on the wrong language. curAudioTrackIndexRef/
    // curSubtitleTrackIndexRef instead remember the track's POSITION,
    // recorded at selection time — libVLC enumerates one container's tracks
    // in the same declared order every time it's parsed, so "the Nth
    // subtitle track" reliably means the same actual language both before
    // and after the reload.
    // Confirmed via live device logging that a JS-driven re-assert — even
    // repeated 5x over 2.4s, always computing the right track — still
    // sometimes lost to whatever is overriding it natively. That rules out
    // JS timing/matching as the cause; the retry now lives in the NATIVE
    // patch itself (desiredTextTrack/desiredAudioTrack — see
    // RCTVLCPlayer.m's scheduleTrackEnforcement), which re-applies the
    // selection on its own schedule with no dependency on the RN bridge or
    // JS timers at all. Still also sending the plain textTrack/audioTrack
    // once here for backward compatibility with a binary built before this
    // native addition (an unrecognized prop is just silently ignored, so
    // this is harmless once every installed build has it).
    const freshAudio0 = aud[curAudioTrackIndexRef.current] || aud[0] || null;
    const freshSub0 = curSubtitleTrackIndexRef.current >= 0 ? (sub[curSubtitleTrackIndexRef.current] || null) : null;
    // EXPERIMENT: repeated native retries of the reported `id` still landed
    // on the wrong language, which points at the id itself being the wrong
    // value to send — not a timing/race problem at all (more retries of a
    // wrong value is still wrong). Trying the track's LIST POSITION instead
    // (curSubtitleTrackIndexRef.current, e.g. 1 for the 2nd subtitle track)
    // in case this build's libVLC/VLCKit combination expects a position
    // rather than the raw id it reports back via videoSubTitlesIndexes.
    console.log('[DPX subtitle] EXPERIMENT sending textTrack as POSITION:',
      curSubtitleTrackIndexRef.current, '(id would have been', freshSub0 ? freshSub0.id : -1, ')');
    vlcRef.current?.setNativeProps({
      textTrack: curSubtitleTrackIndexRef.current,
      desiredTextTrack: curSubtitleTrackIndexRef.current,
      ...(freshAudio0 ? { audioTrack: curAudioTrackIndexRef.current, desiredAudioTrack: curAudioTrackIndexRef.current } : {}),
    });
    // Both seeks below send seekTime (absolute ms — see seekPlayerTo's
    // comment) AND the older fraction-based `seek`, together. seekTime is a
    // NEW native prop this session added; if the currently-installed binary
    // predates it, react-native silently drops an unrecognized prop and
    // seeking would otherwise do nothing at all. Sending both means whichever
    // one the installed build actually understands takes effect — harmless
    // once every build has the new native code, since seek's isSeekable gate
    // usually holds for regular VOD anyway.
    const knownDurationMs = info?.duration || (duration ? duration * 1000 : 0);
    if (pendingStyleResume.current != null) {
      const target = pendingStyleResume.current;
      pendingStyleResume.current = null;
      startedSeek.current = true;
      vlcRef.current?.setNativeProps({
        seekTime: Math.max(0, Math.round(target * 1000)),
        ...(knownDurationMs ? { seek: Math.max(0, Math.min(1, (target * 1000) / knownDurationMs)) } : {}),
      });
      setCurrentTime(target);
    } else if (!startedSeek.current && startPosition && (kind === 'movie' || kind === 'episode')) {
      startedSeek.current = true;
      vlcRef.current?.setNativeProps({
        seekTime: Math.max(0, Math.round(startPosition * 1000)),
        ...(knownDurationMs ? { seek: Math.max(0, Math.min(1, (startPosition * 1000) / knownDurationMs)) } : {}),
      });
    }
    // Initial start is handled natively now (the play() readiness gate in
    // the library patch), so this isn't load-bearing for first playback any
    // more. It matters for the subtitle-STYLE reload path: that fully
    // recreates the player, and after seeking back to the restored position
    // above we re-assert the intended play state so it resumes cleanly
    // rather than sitting paused. No-op if playback is already running.
    if (wantPlayingRef.current) ensurePlaying();
    else vlcRef.current?.resume(false);
    // Stretch (videoAspectRatio) hits the same race the track selection
    // above already had to work around: set too early, right as a freshly
    // (re)created player is still parsing the media, libVLC silently drops
    // it once it settles on the source's own aspect — which is exactly why
    // Stretch was rendering identically to Original. There's no native
    // "desired" retry for this prop the way there is for tracks, so this
    // re-asserts it once after a short settle delay, same 400ms used
    // elsewhere in this codebase for the same class of race.
    clearTimeout(aspectEnforceTimer.current);
    aspectEnforceTimer.current = setTimeout(() => {
      vlcRef.current?.setNativeProps({ videoAspectRatio: aspectRef.current || null });
    }, 400);
  }
  function onVlcProgress(p) {
    const ct = (p?.currentTime || 0) / 1000;
    // Style-reload freeze-frame: progress ticking again means the reloaded
    // player is really playing — but only lift the cover once the resume
    // seek has LANDED (ct back near the saved position), otherwise the first
    // ticks from 0:00 would flash the movie's opening frames underneath.
    if (styleFreezeOn.current && ct >= freezeTarget.current - 5) clearStyleFreeze();
    lastPos.current = ct;
    lastDur.current = (p?.duration || 0) / 1000;
    if (!scrubbing.current && pendingSeek.current == null) setCurrentTime(ct);
    if (p?.duration) setDuration(p.duration / 1000);
    if ((kind === 'movie' || kind === 'episode') && item) {
      const now = Date.now();
      if (now - lastSaveT.current > 10000) {
        lastSaveT.current = now;
        Store.setResume(item, ct, (p?.duration || 0) / 1000);
      }
    }
  }
  function onVlcEnded() { if (nextEp) setShowNextEp(true); }
  function onVlcError() { setLoading(false); setError(t('cantPlayStream')); }
  function onVlcPlaying() {
    setLoading(false); setPlaying(true);
    wantPlayingRef.current = true;
    playingRef.current = true;
    clearEnsure(); // it's actually playing now — stop any pending resume nudges
  }
  // libVLC can report a transient "Paused" state of its own accord while
  // it's still opening/buffering a fresh source, before it ever actually
  // played a frame — that's not a real pause and shouldn't be treated as
  // one. Reacting to it here (setPlaying(false) → the `paused` prop below
  // flips true) was leaving freshly-opened movies/episodes sitting frozen
  // on the very first frame until the user manually hit Play, worst on
  // titles with no resume position (nothing else nudges playback forward
  // for those). Once `loading` clears — a real onPlaying/onLoad has
  // happened — later pause events are genuine (user/background) again.
  function onVlcPaused() {
    playingRef.current = false;
    // Not a user pause → don't accept it; nudge back with the resilient
    // retry (a lone resume here used to get dropped mid-transition, which is
    // why a seek/style-change sometimes stuck until a manual play tap).
    if (wantPlayingRef.current) { ensurePlaying(); return; }
    setPlaying(false);
  }

  useEffect(() => {
    if (!IS_VLC) return;
    return () => {
      clearEnsure();
      if ((kind === 'movie' || kind === 'episode') && item) Store.setResume(item, lastPos.current, lastDur.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (IS_VLC) return;
    const statusSub = player.addListener('statusChange', ({ status, error: err }) => {
      if (status === 'readyToPlay') {
        setLoading(false);
        if (player.duration) setDuration(player.duration);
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
      if (player.duration) setDuration(player.duration);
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
    // Only offer "Play Next Episode" for series (nextEp is null for movies/
    // live/the season finale), and only once — playToEnd can in principle
    // fire more than once if something loops.
    const endSub = player.addListener('playToEnd', () => {
      if (nextEp) setShowNextEp(true);
    });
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
      endSub.remove();
      audioSub.remove();
      subsSub.remove();
      audioChangeSub.remove();
      subsChangeSub.remove();
      srcSub.remove();
      vidSub.remove();
      clearTimeout(commitTimer.current);
      clearTimeout(indicatorTimer.current);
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
      // Player options (info bar + icons) up but no panel open: BACK just
      // hides them, same as any other overlay — only when they're ALREADY
      // hidden does BACK fall through to actually leave the player.
      if (showControls) { setShowControls(false); return true; }
      return false;
    });
    return () => sub.remove();
  }, [subStylePanel, trackPanel, showControls]);

  function togglePlay() {
    if (IS_VLC) {
      // Toggle INTENT (wantPlayingRef), then drive VLC to match. Resuming
      // goes through the resilient nudge (same drop-race protection as
      // seek/reload); pausing cancels any pending nudges and pauses
      // imperatively so it can't fight a nudge still in flight.
      const next = !wantPlayingRef.current;
      wantPlayingRef.current = next;
      setPlaying(next);
      if (next) { ensurePlaying(); }
      else { clearEnsure(); playingRef.current = false; vlcRef.current?.resume(false); }
    } else {
      if (player.playing) player.pause(); else player.play();
    }
    bumpControls();
  }

  // VLC switches tracks imperatively via vlcRef.setNativeProps (bypasses
  // React's normal re-render/reconciliation path entirely — see the vlcRef
  // comment up top); expo-video takes the track object imperatively too,
  // through its own player handle.
  function selectAudioTrack(track) {
    if (IS_VLC) vlcRef.current?.setNativeProps({ audioTrack: track?.id });
    else player.audioTrack = track;
    setCurAudioTrack(track);
    curAudioTrackIndexRef.current = audioTracks.indexOf(track);
    setTrackPanel(null);
    bumpControls();
  }
  function selectSubtitleTrack(track) {
    if (IS_VLC) vlcRef.current?.setNativeProps({ textTrack: track ? track.id : -1 });
    else player.subtitleTrack = track;
    setCurSubtitleTrack(track);
    curSubtitleTrackIndexRef.current = track ? subtitleTracks.indexOf(track) : -1;
    setTrackPanel(null);
    bumpControls();
  }
  function cycleFit() { setFit((f) => (f === 'contain' ? 'cover' : f === 'cover' ? 'fill' : 'contain')); bumpControls(); }

  // "Play Next Episode" — auto-advances after NEXT_EP_COUNTDOWN_SEC unless
  // the user picks Play Now or Cancel first, same pattern as every major
  // streaming app's end-of-episode card.
  useEffect(() => {
    if (!showNextEp) return;
    setNextEpCountdown(NEXT_EP_COUNTDOWN_SEC);
    const iv = setInterval(() => {
      setNextEpCountdown((n) => {
        if (n <= 1) { clearInterval(iv); playNextEpisode(); return 0; }
        return n - 1;
      });
    }, 1000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNextEp]);

  function playNextEpisode() {
    if (!nextEp) return;
    const epItem = {
      streamId: String(nextEp.id),
      name: Xtream.episodeDisplayName(seriesName, nextEp.title || t('episode') + ' ' + nextEp.episode_num),
      url: Xtream.buildEpisodeUrl(nextEp),
    };
    Store.setLastEpisode(seriesId, { ...nextEp, season: seriesSeason });
    // replace (not navigate/push) — this keeps the nav stack at one Player
    // entry on top of SeriesDetail, so BACK still lands one screen away no
    // matter how many episodes have auto-advanced in the chain.
    navigation.replace('Player', {
      url: epItem.url, name: epItem.name, kind: 'episode', item: epItem, startPosition: 0,
      seriesEpisodes, seriesEpIndex: seriesEpIndex + 1, seriesId, seriesName, seriesSeason,
    });
  }

  function dismissNextEp() { setShowNextEp(false); navigation.goBack(); }

  const fitLabel = fit === 'contain' ? t('fitOriginal') : fit === 'cover' ? t('fitFill') : t('fitStretch');
  const quality = res ? (res.h >= 2000 ? '4K' : res.h >= 1080 ? 'FHD' : res.h >= 700 ? 'HD' : 'SD') : null;

  // Applies an actual seek to whichever engine is playing — VLC (iOS) takes
  // a 0..1 fraction via its imperative seek() (setNativeProps under the
  // hood — see the vlcRef comment above), not a controlled `seek` prop;
  // expo-video (Android) takes an imperative currentTime assignment in
  // seconds, unchanged from before.
  function seekPlayerTo(target) {
    if (IS_VLC) {
      if (!duration) return;
      // Sends BOTH the new absolute-time seekTime and the older fraction-
      // based seek. seekTime doesn't need libVLC's own isSeekable/duration
      // to be known (fixes catch-up, which never reports either) — but it's
      // a NEW native prop this session added, so an installed binary built
      // before that change would silently ignore it and seeking would do
      // nothing at all. Including the old `seek` fraction too means
      // whichever the running build actually supports takes effect.
      vlcRef.current?.setNativeProps({
        seekTime: Math.max(0, Math.round(target * 1000)),
        seek: Math.max(0, Math.min(1, target / duration)),
      });
      // A seek frequently drops VLC into a brief pause; make sure it comes
      // back on its own (covers the case where it pauses without even
      // emitting onVlcPaused). No-op if it never actually paused.
      if (wantPlayingRef.current) ensurePlaying();
    } else {
      player.currentTime = target;
    }
  }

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
    seekPlayerTo(target);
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
  //
  // Speed escalates in tiers (2x → 4x → 6x → 8x) the same way Netflix/YouTube
  // TV do it, shown live in the center speed-pill (seekIndicator) — this
  // replaces the old fixed "⏪10 / 10⏩" step buttons.
  function seekBy(deltaSec) {
    if (isLive || !duration) return;
    const now = Date.now();
    if (now - seekStreak.current.t < 700) seekStreak.current.n += 1;
    else seekStreak.current.n = 0;
    seekStreak.current.t = now;
    const tier = SEEK_TIERS[Math.min(seekStreak.current.n, SEEK_TIERS.length - 1)];
    const base = pendingSeek.current != null ? pendingSeek.current : (IS_VLC ? currentTime : (player.currentTime || 0));
    const target = Math.max(0, Math.min(duration, base + deltaSec * tier.mult));
    pendingSeek.current = target;
    setCurrentTime(target);
    setSeekIndicator({ dir: deltaSec >= 0 ? 1 : -1, label: tier.label });
    bumpControls();
    clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      if (pendingSeek.current != null) {
        seekPlayerTo(pendingSeek.current);
        pendingSeek.current = null;
      }
    }, 450);
    // Lingers a bit past the commit so a burst of presses reads as one
    // continuous seek gesture instead of the pill blinking on/off between
    // presses that land more than 450ms but less than ~1s apart.
    clearTimeout(indicatorTimer.current);
    indicatorTimer.current = setTimeout(() => setSeekIndicator(null), 900);
  }
  // Dedicated media keys (⏪/⏩/⏯ buttons on remotes that have them) — these
  // never conflict with D-pad focus navigation, so they stay armed always.
  useTVMediaKeys({ enabled: !isLive && !error, onSeekBy: seekBy, onTogglePlay: togglePlay });
  // While the controls are hidden, ANY key brings them back on boxes whose
  // TVEventHandler delivers key events. Boxes that don't are covered by the
  // invisible focusable wake layer rendered below — OK on it is a plain
  // native press, which works on every device.
  useTVWake({ enabled: IS_TV && !showControls && !error && !trackPanel && !subStylePanel && !showNextEp, onWake: bumpControls });

  const shownFrac = scrubFrac !== null ? scrubFrac : (duration ? Math.min(1, currentTime / duration) : 0);
  const shownTime = scrubFrac !== null ? scrubFrac * (duration || 0) : currentTime;

  // Fill/crop ("cover") fit still has no native equivalent to lean on, so
  // it's faked the same way as LiveVideoView.js: leave VLC in its default
  // letterboxed render and scale the whole view up (clipped by the wrapper
  // below) by just enough to push the bars off-screen. vlcAspectRatio
  // (Stretch) is computed earlier in this component, near `fit`.
  let vlcCoverScale = 1;
  if (IS_VLC && fit === 'cover' && res?.w && res?.h && winW && winH) {
    const containScale = Math.min(winW / res.w, winH / res.h);
    const coverScaleAbs = Math.max(winW / res.w, winH / res.h);
    vlcCoverScale = coverScaleAbs / containScale;
  }

  return (
    <View style={styles.wrap}>
      {IS_VLC ? (
        <View style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]}>
          <VLCPlayer
            ref={vlcRef}
            style={[StyleSheet.absoluteFill, { transform: [{ scale: vlcCoverScale }] }]}
            source={vlcSource}
            paused={!playing}
            videoAspectRatio={vlcAspectRatio}
            autoplay
            onLoad={onVlcLoad}
            onProgress={onVlcProgress}
            onEnded={onVlcEnded}
            onError={onVlcError}
            onPlaying={onVlcPlaying}
            onPaused={onVlcPaused}
            onSnapshot={onVlcSnapshot}
          />
        </View>
      ) : (
        <VideoView player={player} style={StyleSheet.absoluteFill} contentFit={fit} nativeControls={false} subtitleStyle={subStyle} />
      )}

      {/* Freeze-frame cover during a subtitle-style reload (iOS/VLC) — the
          snapshot of the last frame sits over the player while it recreates
          underneath, so no black flash reaches the user. Lifted from
          onVlcProgress once playback is back at the saved position. */}
      {styleFreeze ? (
        <Image
          source={{ uri: styleFreeze }}
          style={StyleSheet.absoluteFill}
          resizeMode={fit === 'contain' ? 'contain' : fit === 'cover' ? 'cover' : 'stretch'}
          pointerEvents="none"
          fadeDuration={0}
        />
      ) : null}

      {/* Tap-catcher ABOVE the video — tapping empty space toggles the controls.
          On TV it must be excluded from D-pad focus entirely: an invisible
          full-screen focusable was stealing focus from the real controls
          (focus "stuck", seek bar unreachable), and OK presses on it toggled
          the controls unpredictably. TV shows/hides via useTVWake instead. */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => { setShowControls((v) => !v); setUiTick((n) => n + 1); }}
        focusable={false}
        isTVSelectable={false}
        // Dead while any overlay (track/style panel, next-episode card) is
        // up: taps outside the panel were silently toggling showControls
        // underneath it, so after closing the panel the controls were in an
        // unexpected state — one source of "the buttons sometimes don't
        // respond". Overlays own their dismissal (close button / BACK).
        pointerEvents={trackPanel || subStylePanel || showNextEp || error ? 'none' : 'auto'}
      />

      {/* TV wake layer — mounted ONLY while the controls are hidden. With the
          controls unmounted there'd be nothing focusable left, so remote
          presses went nowhere ("app looks frozen"). This invisible layer takes
          focus and OK on it is a plain native press that shows the controls —
          works on every box, no TVEventHandler needed. It unmounts as soon as
          the controls appear, so it can never steal focus from real buttons. */}
      {IS_TV && !showControls && !error && !trackPanel && !subStylePanel && !showNextEp ? (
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
      {/* On error, the normal top bar/controls never show (gated on !error
          below) — this used to leave the user stuck staring at a red error
          line with no way to leave the player except backing out via a
          hardware/gesture back. A dedicated close button here means an
          error is always dismissable on its own, no other tap required. */}
      {error ? (
        <View style={[styles.center, { width: winW, height: winH }]}>
          <CloseX onPress={() => navigation.goBack()} style={[styles.closeBtn, styles.errorCloseBtn]} size={IS_TV ? 18 : 16} hasTVPreferredFocus />
          <Text style={styles.error}>{error}</Text>
        </View>
      ) : null}

      {/* Modern speed-tier seek pill — center screen, Netflix/YouTube-TV
          style. Independent of showControls so it still appears if seeking
          via the dedicated remote rewind/forward keys while the controls
          are hidden. */}
      {seekIndicator ? (
        <View style={styles.seekPillWrap} pointerEvents="none">
          <View style={styles.seekPill}>
            <Ionicons name={seekIndicator.dir < 0 ? 'play-back' : 'play-forward'} size={IS_TV ? 24 : 19} color={COLORS.gold} />
            <Text style={styles.seekPillMult}>{seekIndicator.label}</Text>
            <Text style={styles.seekPillTime}>{fmtTime(shownTime)}</Text>
          </View>
        </View>
      ) : null}

      {showControls && !error && !trackPanel && !subStylePanel && !showNextEp ? (
        <>
          {/* Top bar — title + quality badge + aspect + close */}
          <View style={styles.topBar}>
            <Text style={styles.nameText} numberOfLines={1}>{name}{isLive ? ' · LIVE' : ''}</Text>
            {quality ? <Text style={styles.qualityTag}>{quality}</Text> : null}
            <TVFocusable style={styles.fitBtn} onPress={cycleFit} hitSlop={8}>
              <Ionicons name="scan-outline" size={IS_TV ? 16 : 14} color="#fff" style={{ marginRight: 5 }} />
              <Text style={styles.fitTxt}>{fitLabel}</Text>
            </TVFocusable>
            <CloseX onPress={() => navigation.goBack()} style={styles.closeBtn} size={IS_TV ? 18 : 16} />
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
              {/* TV-only seek buttons — plain icons now, since the actual
                  jump distance escalates with the press streak (see seekBy's
                  SEEK_TIERS) and no longer matches a fixed "10". The live
                  speed (2x/4x/6x/8x) shows in the center pill instead. */}
              {IS_TV && !isLive ? (
                <TVFocusable style={styles.ctrlBtn} onPress={() => seekBy(-10)}>
                  <Ionicons name="play-back" size={IS_TV ? 19 : 16} color="#fff" />
                </TVFocusable>
              ) : null}

              {/* Play holds initial focus on TV: controls appear → OK
                  immediately play/pauses, LEFT reaches rewind, RIGHT reaches
                  forward, no hunting. */}
              <TVFocusable style={[styles.ctrlBtn, styles.playBtn]} onPress={togglePlay} hasTVPreferredFocus hitSlop={10}>
                <Ionicons name={playing ? 'pause' : 'play'} size={IS_TV ? 24 : 20} color="#201500" />
              </TVFocusable>

              {IS_TV && !isLive ? (
                <TVFocusable style={styles.ctrlBtn} onPress={() => seekBy(10)}>
                  <Ionicons name="play-forward" size={IS_TV ? 19 : 16} color="#fff" />
                </TVFocusable>
              ) : null}

              {/* Audio + subtitle track selection: works on both engines now
                  (VLC switches via the audioTrack/textTrack props). */}
              <TVFocusable style={styles.ctrlBtn} onPress={() => setTrackPanel('audio')} hitSlop={10}>
                <Ionicons name="musical-notes-outline" size={IS_TV ? 17 : 15} color="#fff" style={{ marginRight: 6 }} />
                <Text style={styles.ctrlIcon}>{t('audio')}</Text>
              </TVFocusable>
              <TVFocusable style={styles.ctrlBtn} onPress={() => setTrackPanel('subs')} hitSlop={10}>
                <Ionicons name="language-outline" size={IS_TV ? 18 : 16} color="#fff" style={{ marginRight: 6 }} />
                <Text style={styles.ctrlIcon}>{t('subtitles')}</Text>
              </TVFocusable>
              {/* Subtitle STYLE — Android applies it live via expo-video's
                  subtitleStyle prop, works fine, stays enabled. iOS/VLC
                  applies it through libVLC freetype init options, which
                  forces a full player reload — and that reload has proven
                  unable to reliably restore the user's chosen subtitle
                  track afterward (it lands on a different language),
                  something several rounds of JS- and native-level fixes
                  couldn't pin down. Hidden on iOS until there's a real fix
                  — not worth risking a movie's subtitle selection for a
                  cosmetic size/background tweak in the meantime. */}
              {!IS_VLC ? (
                <TVFocusable style={styles.ctrlBtn} onPress={() => setSubStylePanel(true)} hitSlop={10}>
                  <Ionicons name="color-palette-outline" size={IS_TV ? 17 : 15} color="#fff" style={{ marginRight: 6 }} />
                  <Text style={styles.ctrlIcon}>{t('subtitleStyle')}</Text>
                </TVFocusable>
              ) : null}
            </View>
          </View>
        </>
      ) : null}

      {subStylePanel ? (
        <View style={styles.trackPanel}>
          <View style={styles.trackTabs}>
            <Text style={[styles.trackTabText, styles.trackTabTextActive, { flex: 1, textAlign: 'center', paddingVertical: 12 }]}>{t('subtitleStyle')}</Text>
            <CloseX onPress={() => { setSubStylePanel(false); bumpControls(); }} style={styles.trackClose} />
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
          {/* One button, one list — no tab switcher. See LivePlayerScreen.js
              for the same fix and the reasoning. */}
          <View style={styles.trackTabs}>
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              {trackPanel !== 'audio' ? <Ionicons name="language-outline" size={16} color={COLORS.gold} /> : null}
              <Text style={[styles.trackTabText, styles.trackTabTextActive, { fontSize: styles.trackPanelTitle.fontSize, paddingVertical: styles.trackPanelTitle.paddingVertical }]}>
                {trackPanel === 'audio' ? t('audio') : t('subtitles')}
              </Text>
            </View>
            <CloseX onPress={() => { setTrackPanel(null); bumpControls(); }} style={styles.trackClose} hasTVPreferredFocus />
          </View>
          <ScrollView style={styles.trackList} contentContainerStyle={{ padding: 10, gap: 6 }} showsVerticalScrollIndicator={false}>
            {trackPanel === 'audio' ? (
              audioTracks.length ? audioTracks.map((tr, i) => {
                const active = sameTrack(tr, curAudioTrack);
                return (
                  <TVFocusable key={tr.id || i} style={[styles.trackItem, active && styles.trackItemActive]} focusScale={1} onPress={() => selectAudioTrack(tr)}>
                    <Text style={[styles.trackItemText, active && styles.trackItemTextActive]}>{tr.label || tr.language || tr.name || `Track ${i + 1}`}</Text>
                    {active ? <Text style={styles.trackCheck}>✓</Text> : null}
                  </TVFocusable>
                );
              }) : <Text style={styles.trackEmpty}>—</Text>
            ) : (
              <>
                <TVFocusable style={[styles.trackItem, !curSubtitleTrack && styles.trackItemActive]} focusScale={1} onPress={() => selectSubtitleTrack(null)}>
                  <Text style={[styles.trackItemText, !curSubtitleTrack && styles.trackItemTextActive]}>{t('off')}</Text>
                  {!curSubtitleTrack ? <Text style={styles.trackCheck}>✓</Text> : null}
                </TVFocusable>
                {subtitleTracks.map((tr, i) => {
                  const active = sameTrack(tr, curSubtitleTrack);
                  return (
                    <TVFocusable key={tr.id || i} style={[styles.trackItem, active && styles.trackItemActive]} focusScale={1} onPress={() => selectSubtitleTrack(tr)}>
                      <Text style={[styles.trackItemText, active && styles.trackItemTextActive]}>{tr.label || tr.language || tr.name || `Track ${i + 1}`}</Text>
                      {active ? <Text style={styles.trackCheck}>✓</Text> : null}
                    </TVFocusable>
                  );
                })}
              </>
            )}
          </ScrollView>
        </View>
      ) : null}

      {/* "Play Next Episode" — modern end-card, same idea as every major
          streaming app: auto-advances after a countdown unless the user
          picks Play Now or backs out to the series page first. */}
      {showNextEp && nextEp ? (
        <View style={[styles.nextEpWrap, { width: winW, height: winH }]} pointerEvents="box-none">
          <View style={styles.nextEpCard}>
            {(nextEp.info?.movie_image || nextEp.info?.cover_big) ? (
              <Image source={{ uri: nextEp.info.movie_image || nextEp.info.cover_big }} style={styles.nextEpThumb} />
            ) : (
              <View style={[styles.nextEpThumb, styles.nextEpThumbPh]}><Ionicons name="film-outline" size={30} color={COLORS.muted} /></View>
            )}
            <Text style={styles.nextEpLabel}>{t('playNext')}</Text>
            <Text style={styles.nextEpTitle} numberOfLines={2}>
              {t('episode')} {nextEp.episode_num}{nextEp.title ? ` — ${nextEp.title}` : ''}
            </Text>
            <View style={styles.nextEpBtnRow}>
              <TVFocusable style={styles.nextEpPlayBtn} onPress={playNextEpisode} hasTVPreferredFocus>
                <Ionicons name="play" size={IS_TV ? 15 : 13} color="#201500" style={{ marginRight: 6 }} />
                <Text style={styles.nextEpPlayText}>{`${t('playNextYes')} · ${nextEpCountdown}`}</Text>
              </TVFocusable>
              <TVFocusable style={styles.nextEpCancelBtn} onPress={dismissNextEp}>
                <Text style={styles.nextEpCancelText}>{t('backToSeries')}</Text>
              </TVFocusable>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#000' },
  center: { position: 'absolute', top: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  error: { color: COLORS.red, fontSize: 15, fontWeight: '600', textAlign: 'center', paddingHorizontal: 30 },

  // Center-screen speed-tier seek pill (2x/4x/6x/8x), replacing the old
  // fixed "⏪10/10⏩" step labels on the buttons themselves.
  seekPillWrap: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  seekPill: {
    flexDirection: 'row', alignItems: 'center', gap: IS_TV ? 14 : 10,
    backgroundColor: 'rgba(10,14,22,0.82)', borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.5)',
    borderRadius: 999, paddingHorizontal: IS_TV ? 30 : 22, paddingVertical: IS_TV ? 16 : 12,
  },
  seekPillIcon: { color: COLORS.gold, fontSize: IS_TV ? 26 : 20, fontWeight: '900' },
  seekPillMult: {
    color: '#201500', backgroundColor: COLORS.gold, fontSize: IS_TV ? 17 : 14, fontWeight: '900',
    borderRadius: 999, paddingHorizontal: IS_TV ? 14 : 10, paddingVertical: IS_TV ? 5 : 3, overflow: 'hidden',
  },
  seekPillTime: { color: '#fff', fontSize: IS_TV ? 17 : 14, fontWeight: '700', fontVariant: ['tabular-nums'] },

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
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: IS_TV ? 15 : 12, marginRight: 10,
  },
  fitTxt: { color: '#fff', fontSize: IS_TV ? 14 : 12.5, fontWeight: '700' },
  closeBtn: {
    width: IS_TV ? 40 : 34, height: IS_TV ? 40 : 34, borderRadius: IS_TV ? 20 : 17,
    backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center',
  },
  // Positions the same close button top-right on the error overlay, which
  // has no top bar of its own to sit inside of.
  errorCloseBtn: {
    position: 'absolute', top: IS_TV ? 24 : 16, right: IS_TV ? 44 : 18,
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
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: IS_TV ? 18 : 14, paddingVertical: IS_TV ? 12 : 9,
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
  trackTabText: { color: COLORS.text2, fontSize: 12, fontWeight: '700' },
  trackTabTextActive: { color: COLORS.gold },
  trackPanelTitle: { flex: 1, textAlign: 'center', paddingVertical: 12, fontSize: 13 },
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

  // "Play Next Episode" end-card — centered, same recipe as the live-player
  // error card: explicit window width/height rather than absoluteFillObject
  // (which on some Android TV boxes didn't reliably center over a native
  // VideoView surface), dim backdrop, everything centered inside.
  nextEpWrap: { position: 'absolute', top: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(6,9,15,0.82)' },
  nextEpCard: {
    width: 360, maxWidth: '86%', alignItems: 'center', gap: 8, backgroundColor: 'rgba(15,20,30,0.97)',
    borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.35)', borderRadius: 20, padding: IS_TV ? 26 : 20,
    shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 10,
  },
  nextEpThumb: { width: IS_TV ? 130 : 100, height: IS_TV ? 130 : 100, borderRadius: 14, backgroundColor: COLORS.bg2, marginBottom: 4 },
  nextEpThumbPh: { alignItems: 'center', justifyContent: 'center' },
  nextEpLabel: { color: COLORS.gold, fontSize: IS_TV ? 12 : 10.5, fontWeight: '800', letterSpacing: 1.5, textTransform: 'uppercase' },
  nextEpTitle: { color: '#fff', fontSize: IS_TV ? 17 : 15, fontWeight: '700', textAlign: 'center' },
  nextEpBtnRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  nextEpPlayBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.gold, borderRadius: 999, paddingHorizontal: IS_TV ? 18 : 14, paddingVertical: IS_TV ? 12 : 9 },
  nextEpPlayText: { color: '#201500', fontWeight: '900', fontSize: IS_TV ? 13.5 : 12 },
  nextEpCancelBtn: { backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 999, paddingHorizontal: IS_TV ? 16 : 12, paddingVertical: IS_TV ? 12 : 9 },
  nextEpCancelText: { color: COLORS.text2, fontWeight: '700', fontSize: IS_TV ? 13 : 11.5 },
});
