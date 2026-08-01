import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { VideoView } from 'expo-video';
import { VLCPlayer } from 'react-native-vlc-media-player';
import { vlcSubtitleInitOptions } from '../subtitleStyle';

export const IS_VLC = Platform.OS === 'ios';

// react-native-vlc-media-player declares a `resizeMode` PropType but its iOS
// native module (RCTVLCPlayerManager.m) never actually exports it as a view
// property — there is no RCT_EXPORT_VIEW_PROPERTY for it, only for
// `videoAspectRatio`. So on iOS, passing resizeMode was always a silent
// no-op: the Stretch/Fill/Original button changed its own label (plain JS
// state) but never touched the picture. `videoAspectRatio` is the only
// resize lever this library actually wires up on iOS, so all three modes
// below are built from that one string prop:
//   - Original (contain): leave it unset — VLC letterboxes to the source's
//     own aspect ratio by default, which IS "contain".
//   - Stretch (fill): force it to the CONTAINER's own aspect ratio. VLC then
//     assumes the video has that ratio and fits it exactly, distorting the
//     picture to fill every pixel if the source ratio differs — that
//     distortion is literally what "Stretch" means.
//   - Fill/crop (cover): videoAspectRatio has no crop mode, so this is faked
//     by leaving VLC in its default contain/letterbox render and then
//     scaling the whole player view up (via transform) by just enough to
//     push the letterbox bars off-screen, clipped by an overflow:hidden
//     wrapper — the standard aspectFit-to-aspectFill trick.
//
// `onError` fires once per failed load, same trigger point PlaybackContext's
// fallback-retry chain already reacts to on Android via the expo-video
// player's statusChange. `onLoad`/`audioTrackId`/`subtitleTrackId` are the
// VLC-only track-selection path (Stage 2): the fullscreen live screen reads
// tracks from onLoad and passes the chosen numeric ids back down. They're
// no-ops on the expo-video side (Android drives tracks off the player
// object directly), and the mini player just omits them entirely.
export default function LiveVideoView({ player, uri, headers, playing, onError, onLoad, audioTrackId, subtitleTrackId, style, contentFit, subtitleStyle }) {
  // Source pixel size, refreshed from VLC's onLoad every time a new stream
  // opens (channel zap = new size). Only used to compute the "cover" scale
  // below — "Stretch" only needs the CONTAINER's ratio, not the source's.
  const [videoSize, setVideoSize] = useState(null);
  // The player's OWN box, measured from the wrapper below — not the window.
  // Stretch/cover have to be computed against the space this view actually
  // occupies: fullscreen that happens to equal the window, but the mini
  // player is a small panel with a completely different shape, and using
  // window dimensions there produced an aspect ratio that didn't match its
  // box, so "Stretch" still left bars down the sides. Falls back to the
  // window until the first layout pass reports real numbers.
  const win = useWindowDimensions();
  const [boxSize, setBoxSize] = useState(null);
  const onBoxLayout = (e) => {
    const { width, height } = e.nativeEvent.layout;
    if (!width || !height) return;
    setBoxSize((prev) => (prev && prev.w === width && prev.h === height ? prev : { w: width, h: height }));
  };
  const winW = boxSize?.w || win.width;
  const winH = boxSize?.h || win.height;
  const vlcAspectRatio = contentFit === 'fill' && winW && winH ? `${Math.round(winW)}:${Math.round(winH)}` : undefined;
  // Memoized so this object keeps the SAME reference across renders that
  // don't actually change uri/headers/subtitleStyle — an inline
  // `source={{...}}` literal is a brand new object every render, and
  // VLCPlayer's native setSource (iOS) unconditionally tears down and
  // recreates the player + restarts the stream from scratch every time it's
  // called, with no dedup of its own. That was firing on every re-render
  // this component's parent caused (audio/subtitle track picks, resolution
  // polling, control-bar toggles), restarting live playback far more than
  // just on an actual channel change. Only a real uri/headers/style change
  // should ever reload here. Computed unconditionally (before the early
  // returns below) so the hook order never shifts across renders where `uri`
  // toggles null ⇄ set (e.g. stopLive) while this component stays mounted.
  // Deps are the SCALAR values, never the objects: `headers`/`subtitleStyle`
  // get fresh identities from parent state updates whose contents haven't
  // changed (e.g. the async saved-style read resolving after mount), and a
  // new-identity source — even structurally identical — reaches native
  // setSource and restarts the stream. Scalars only change when the real
  // configuration does.
  const ua = headers?.['User-Agent'];
  const subSize = subtitleStyle?.sizeScale;
  const subBg = subtitleStyle?.background;
  const initOptions = useMemo(() => ([
    ...(ua ? [`--http-user-agent=${ua}`] : []),
    ...vlcSubtitleInitOptions(subtitleStyle),
    // Zapping speed: libVLC's defaults (network-caching ~1000ms, plus its
    // clock-sync logic waiting to confirm timing before it starts clocking
    // frames out) are tuned for stability over a fast channel change, and
    // together they're what made every zap take 5-6s even on a fine SD
    // connection. Live TV specifically wants "start now, rebuffer if it
    // must" — VOD (PlayerScreen) is untouched, that keeps libVLC's safer
    // defaults since a slow-starting movie is a much smaller deal than a
    // slow zap.
    '--network-caching=300',
    '--live-caching=300',
    '--clock-jitter=0',
    '--clock-synchro=0',
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]), [ua, subSize, subBg]);
  const source = useMemo(() => ({ uri, initOptions }), [uri, initOptions]);

  // libVLC auto-enables the first subtitle track the moment it discovers the
  // stream's tracks — AFTER the textTrack=-1 prop was applied at mount (the
  // tracks didn't exist yet, so that early -1 was a no-op and the auto-pick
  // silently overrode it). That's why channels played with subtitles nobody
  // selected. Re-asserting the CURRENT selection right when onLoad reports
  // the tracks wins that race — same recipe PlayerScreen uses for VOD.
  //
  // Deliberately NOT synchronous with onLoad, though: enforcing a track
  // switch that early — right as a freshly (re)created player is only just
  // starting to output frames — can make libVLC reopen/re-sync its demuxer
  // (confirmed on PlayerScreen: it was resetting the movie to 0:00 and
  // dropping the subtitle selection it was trying to restore). A short delay
  // lets the player genuinely settle first.
  const vlcRef = useRef(null);
  const enforceTrackTimer = useRef(null);
  // BUG FOUND: the delayed enforcement below used to close over
  // subtitleTrackId/audioTrackId at the moment the timer was SCHEDULED —
  // but `onLoad(e)` runs synchronously right after scheduling it, and for
  // live that call is `onVlcLiveLoad`, which immediately resets
  // curAudioTrack/curSubtitleTrack to the NEW channel's defaults. So by the
  // time the delayed timer actually fired 400ms later, it was forcing the
  // PREVIOUS channel's stale track ids onto the freshly-loaded stream —
  // a very plausible cause of exactly the "channel sometimes stays black on
  // first open" symptom (an id from a different stream's track list handed
  // to a demuxer that just started). Reading from a ref that's updated every
  // render (not the closure) guarantees the timer always uses whatever the
  // CURRENT channel's actual selection is by the time it fires.
  const idsRef = useRef({ subtitleTrackId, audioTrackId });
  idsRef.current = { subtitleTrackId, audioTrackId };
  // Same reasoning as the track ids above, applied to videoAspectRatio: kept
  // in a ref (not read from the closure) so the delayed enforcement below
  // always uses whatever fit mode is CURRENT by the time it fires, not
  // whatever it was when the timer got scheduled.
  const aspectRef = useRef(vlcAspectRatio);
  aspectRef.current = vlcAspectRatio;
  function handleLoad(e) {
    clearTimeout(enforceTrackTimer.current);
    enforceTrackTimer.current = setTimeout(() => {
      const ids = idsRef.current;
      // desiredTextTrack/desiredAudioTrack additionally trigger the native
      // patch's OWN retry schedule (RCTVLCPlayer.m's
      // scheduleTrackEnforcement) — confirmed on PlayerScreen that a single
      // JS-driven re-assert (even repeated) can still lose to whatever
      // overrides it natively; the native-side retry has no dependency on
      // JS/bridge timing at all. Plain textTrack/audioTrack stay too, for a
      // binary built before this native addition.
      vlcRef.current?.setNativeProps({
        textTrack: ids.subtitleTrackId != null ? ids.subtitleTrackId : -1,
        desiredTextTrack: ids.subtitleTrackId != null ? ids.subtitleTrackId : -1,
        ...(ids.audioTrackId != null ? { audioTrack: ids.audioTrackId, desiredAudioTrack: ids.audioTrackId } : {}),
        // "Stretch" (videoAspectRatio) turned out to hit the exact same race
        // as track selection: passing it as a plain prop right when the
        // player is created gets silently dropped once libVLC finishes
        // parsing the freshly (re)loaded media and settles on its own
        // aspect — Stretch looked identical to Original because of this,
        // not because the math was wrong. Re-asserting it here, on the same
        // proven delay as the tracks above, makes it actually stick.
        videoAspectRatio: aspectRef.current || null,
      });
    }, 400);
    const sz = e?.videoSize;
    if (sz?.width && sz?.height) setVideoSize({ w: sz.width, h: sz.height });
    if (onLoad) onLoad(e);
  }
  React.useEffect(() => () => clearTimeout(enforceTrackTimer.current), []);

  // Covers pressing the fit button WHILE a channel is already playing (no
  // new onLoad fires then, so the delayed re-assert above never runs).
  // Turns out libVLC can still drop a videoAspectRatio change made while
  // already playing — not just the "player just created" race the onLoad
  // path guards against — so a single immediate set isn't reliable enough
  // on its own (confirmed by repeatedly cycling modes without reloading:
  // Stretch would silently stop taking effect after a few toggles). Sending
  // it, then sending it again a beat later, catches whatever internal
  // state VLC is still settling right after the change.
  useEffect(() => {
    const val = vlcAspectRatio || null;
    vlcRef.current?.setNativeProps({ videoAspectRatio: val });
    const retry = setTimeout(() => {
      vlcRef.current?.setNativeProps({ videoAspectRatio: val });
    }, 400);
    return () => clearTimeout(retry);
  }, [vlcAspectRatio]);

  if (!IS_VLC) {
    return player ? (
      <VideoView player={player} style={style} contentFit={contentFit} nativeControls={false} subtitleStyle={subtitleStyle} />
    ) : null;
  }
  if (!uri) return null;

  // See the block comment above: fake "cover" by scaling the default
  // letterboxed render up until the bars are pushed out of view, then
  // clipping with the wrapper below. containScale is what VLC already does
  // on its own (fit inside); coverScale is what we actually want (fill,
  // cropping the overflow) — the ratio between them is how much extra we
  // need to scale.
  let coverScale = 1;
  if (contentFit === 'cover' && videoSize?.w && videoSize?.h && winW && winH) {
    const containScale = Math.min(winW / videoSize.w, winH / videoSize.h);
    const coverScaleAbs = Math.max(winW / videoSize.w, winH / videoSize.h);
    coverScale = coverScaleAbs / containScale;
  }

  return (
    <View style={[StyleSheet.absoluteFill, style, { overflow: 'hidden' }]} onLayout={onBoxLayout}>
      <VLCPlayer
        ref={vlcRef}
        style={[StyleSheet.absoluteFill, { transform: [{ scale: coverScale }] }]}
        source={source}
        paused={!playing}
        videoAspectRatio={vlcAspectRatio}
        autoplay
        playInBackground
        onError={onError}
        onLoad={handleLoad}
        audioTrack={audioTrackId != null ? audioTrackId : undefined}
        textTrack={subtitleTrackId != null ? subtitleTrackId : -1}
      />
    </View>
  );
}
