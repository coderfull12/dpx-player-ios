import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { VideoView } from 'expo-video';
import { VLCPlayer } from 'react-native-vlc-media-player';
import { vlcSubtitleInitOptions } from '../subtitleStyle';

export const IS_VLC = Platform.OS === 'ios';

/**
 * Transform that turns VLC's default contain/letterbox render into the
 * requested fit mode, on iOS only. Shared by the live player (this file)
 * and the VOD player (PlayerScreen) so both behave identically.
 *
 * VLC always renders the video fitted INSIDE the box (contain), scaled by
 * `containScale`, leaving letterbox/pillarbox bars on whichever axis has
 * spare room. Reaching the box edge on an axis therefore means scaling by
 * (box size / rendered size) on that axis:
 *   - cover:  scale up uniformly until the letterbox bars are pushed
 *             outside the box; the excess is cropped by the caller's
 *             overflow:hidden. Uniform, so the picture keeps its shape.
 *   - contain / fill: no transform. contain is already what VLC does, and
 *             fill (Stretch) is handled by vlcAspectRatioOption below —
 *             NOT here. A non-uniform scaleX/scaleY on the view was tried
 *             and does not stretch the picture: VLC re-fits its content
 *             inside whatever frame the view ends up with, so uneven view
 *             scaling comes out as a zoom-and-crop (indistinguishable from
 *             cover) instead of the distortion Stretch is supposed to be.
 *             Only libVLC itself can actually distort the picture.
 *
 * Returns [] (no transform) until the source size is known, so nothing is
 * scaled based on a guess.
 */
export function vlcFitTransform(contentFit, videoSize, boxW, boxH) {
  if (contentFit !== 'cover') return [];
  if (!videoSize?.w || !videoSize?.h || !boxW || !boxH) return [];
  const containScale = Math.min(boxW / videoSize.w, boxH / videoSize.h);
  const fx = boxW / (videoSize.w * containScale);
  const fy = boxH / (videoSize.h * containScale);
  return [{ scale: Math.max(fx, fy) }];
}

/**
 * libVLC init option that makes Stretch a real stretch: it forces the
 * decoder's assumed display aspect to the BOX's shape, so libVLC itself
 * renders the picture distorted to fill it — every pixel of the source
 * still visible, just geometrically wrong, which is exactly what Stretch
 * means (and what a view transform provably cannot produce, see above).
 *
 * Deliberately an INIT option rather than the `videoAspectRatio` prop.
 * That prop is applied to an already-running player, and libVLC discards
 * it whenever it re-settles — which is why Stretch kept working once and
 * then breaking after the modes were cycled, no matter how many times it
 * was re-asserted. An init option is baked in at player creation, the one
 * moment it can't be overridden by a later re-settle. The cost is that
 * changing to/from Stretch recreates the player (a brief reload), which is
 * why callers route it through their existing reload-with-resume path.
 *
 * Returns [] for every other mode, leaving libVLC in its default contain.
 */
export function vlcAspectRatioOption(contentFit, boxW, boxH) {
  if (contentFit !== 'fill' || !boxW || !boxH) return [];
  return [`--aspect-ratio=${Math.round(boxW)}:${Math.round(boxH)}`];
}

// react-native-vlc-media-player declares a `resizeMode` PropType but its iOS
// native module (RCTVLCPlayerManager.m) never actually exports it as a view
// property — there is no RCT_EXPORT_VIEW_PROPERTY for it, only for
// `videoAspectRatio`. So on iOS, passing resizeMode was always a silent
// no-op: the Stretch/Fill/Original button changed its own label (plain JS
// state) but never touched the picture.
//
// videoAspectRatio (the one native resize lever that DOES exist) was tried
// for Stretch and abandoned. It works on a freshly loaded stream but does
// not survive being toggled: libVLC re-derives its own aspect whenever it
// re-settles, so Stretch → Original → Fill → Stretch left the picture
// wrong, and no amount of re-asserting the prop (immediately, delayed, or
// both) made it reliable — each attempt just moved which toggle sequence
// broke it.
//
// So NONE of the three modes touch native aspect handling now. VLC is left
// permanently in its default contain/letterbox render — a known, stable
// starting point — and all three modes are pure JS transforms on top of
// it, clipped by the overflow:hidden wrapper. Same mechanism that made
// Fill reliable from the start, now used for all three:
//   - Original (contain): nothing to do. VLC's default already IS contain.
//   - Fill/crop (cover): uniform scale up until the letterbox bars are
//     pushed outside the box — the standard aspectFit→aspectFill trick.
//     Pure JS (vlcFitTransform), deterministic, no native involvement.
//   - Stretch (fill): the ONE mode that genuinely needs libVLC, since only
//     the decoder can distort the picture — a view transform just zooms
//     and crops. Done with the --aspect-ratio INIT option
//     (vlcAspectRatioOption), which is applied at player creation and so
//     can't be discarded later the way the videoAspectRatio prop was.
//     Switching to/from Stretch therefore changes initOptions, which
//     recreates the player — a brief reload, deliberately accepted as the
//     price of it being correct every time.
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
  // Stretch is baked in here rather than set on the running player — see
  // vlcAspectRatioOption. Included in the deps below on purpose: changing
  // to/from Stretch SHOULD recreate the player, that's the mechanism.
  const aspectOpt = vlcAspectRatioOption(contentFit, winW, winH).join('|');
  const initOptions = useMemo(() => ([
    ...(ua ? [`--http-user-agent=${ua}`] : []),
    ...vlcSubtitleInitOptions(subtitleStyle),
    ...(aspectOpt ? aspectOpt.split('|') : []),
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
  ]), [ua, subSize, subBg, aspectOpt]);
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
      });
    }, 400);
    const sz = e?.videoSize;
    if (sz?.width && sz?.height) setVideoSize({ w: sz.width, h: sz.height });
    if (onLoad) onLoad(e);
  }
  React.useEffect(() => () => clearTimeout(enforceTrackTimer.current), []);

  if (!IS_VLC) {
    return player ? (
      <VideoView player={player} style={style} contentFit={contentFit} nativeControls={false} subtitleStyle={subtitleStyle} />
    ) : null;
  }
  if (!uri) return null;

  const fitTransform = vlcFitTransform(contentFit, videoSize, winW, winH);

  return (
    <View style={[StyleSheet.absoluteFill, style, { overflow: 'hidden' }]} onLayout={onBoxLayout}>
      {/* Held back for one layout pass until the box has been measured.
          Stretch's aspect ratio is an INIT option, so mounting the player
          before the real box size is known would build it with the wrong
          ratio (the window's) and then immediately rebuild it once layout
          reported the true size — a visible extra reload, worst of all in
          the mini player, whose box is nothing like the window. Waiting
          costs one frame and gets it right the first time. */}
      {boxSize ? (
        <VLCPlayer
          ref={vlcRef}
          style={[StyleSheet.absoluteFill, { transform: fitTransform }]}
          source={source}
          paused={!playing}
          autoplay
          playInBackground
          onError={onError}
          onLoad={handleLoad}
          audioTrack={audioTrackId != null ? audioTrackId : undefined}
          textTrack={subtitleTrackId != null ? subtitleTrackId : -1}
        />
      ) : null}
    </View>
  );
}
