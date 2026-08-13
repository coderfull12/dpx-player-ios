import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { VideoView } from 'expo-video';
import { VLCPlayer } from 'react-native-vlc-media-player';
import { vlcSubtitleInitOptions } from '../subtitleStyle';

export const IS_VLC = Platform.OS === 'ios';

/**
 * Transform that turns VLC's default contain/letterbox render into "Fill"
 * (cover), on iOS only. Shared by the live player (this file) and the VOD
 * player (PlayerScreen) so both behave identically.
 *
 * VLC always renders the video fitted INSIDE the box (contain), scaled by
 * `containScale`, leaving letterbox/pillarbox bars on whichever axis has
 * spare room. Reaching the box edge means scaling up uniformly by
 * (box size / rendered size), whichever axis needs more — the excess is
 * cropped by the caller's overflow:hidden. Uniform on purpose: an UNEVEN
 * scaleX/scaleY was tried for Stretch and does not stretch the picture —
 * VLC re-fits its content inside whatever frame the view ends up with, so
 * that only ever comes out as a zoom-and-crop. Stretch is handled below
 * instead, via libVLC's own aspect-ratio setting — the one thing that can
 * actually distort the picture.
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

/** `"W:H"` for Stretch, passed to VLCPlayer's `videoAspectRatio` prop — see
 * the block comment below for why this must only ever be set once, at
 * player creation, never as a later correction.
 */
export function vlcAspectRatioFor(contentFit, boxW, boxH) {
  if (contentFit !== 'fill' || !boxW || !boxH) return undefined;
  return `${Math.round(boxW)}:${Math.round(boxH)}`;
}

// react-native-vlc-media-player declares a `resizeMode` PropType but its iOS
// native module (RCTVLCPlayerManager.m) never actually exports it as a view
// property — there is no RCT_EXPORT_VIEW_PROPERTY for it, only for
// `videoAspectRatio`. So on iOS, passing resizeMode was always a silent
// no-op: the Stretch/Fill/Original button changed its own label (plain JS
// state) but never touched the picture.
//
// videoAspectRatio (the one native resize lever that DOES exist) had TWO
// separate bugs stacked on top of each other, found one at a time:
//
// 1) RCTVLCPlayer.m was handing VLCMediaPlayer a C string from
//    `cStringUsingEncoding:`, which Apple documents as valid only until the
//    current autorelease pool empties — i.e. almost immediately after the
//    call returns. VLCMediaPlayer stores that raw pointer rather than
//    copying it, so it worked instantly (before the memory was reused) and
//    read garbage later. Fixed in `patches/react-native-vlc-media-player`:
//    RCTVLCPlayer.m now keeps a heap-owned copy alive for the player's
//    lifetime, the same technique already used there for track selection.
//
// 2) Even with that fixed, changing videoAspectRatio on a player that's
//    ALREADY RUNNING doesn't reliably re-layout the picture — confirmed as
//    a known libVLC limitation (aspect-ratio changes not taking effect on
//    an active vout), not something either side of the RN bridge controls.
//    It only reliably applies at the moment a player is first created.
//    This is why Stretch was perfect on first load but broke the moment it
//    was re-selected after switching away from it, and why the mini player
//    (whose real box size isn't known until a layout pass after the player
//    already started) could never self-correct once running.
//
// Given (2), the only way to make Stretch reliable is to never need a live
// correction at all — so on iOS, Stretch is no longer a toggle. There is no
// picture-mode button on iOS any more (LivePlayerScreen.js / PlayerScreen.js
// hide it, gated on IS_VLC); the app always plays Stretch there, and
// contentFit reaching this component is always 'fill'. Android is
// unaffected — its picture-mode button still cycles Original/Fill/Stretch
// normally, since expo-video's contentFit has none of these problems.
// videoAspectRatio is therefore only ever set ONCE, at player creation, and
// the one remaining requirement is that the box size be known BEFORE that
// creation — see the render below.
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

  // surfaceType="textureView": the default SurfaceView is a separate
  // OS-composited layer that can "punch through" the normal view hierarchy —
  // confirmed as the cause of a solid-blue video-surface placeholder color
  // bleeding through on screens that never mount any VideoView at all (Hub,
  // Playlists), on top of every other UI element. TextureView composites as
  // an ordinary view, with none of SurfaceView's z-order/window surprises.
  if (!IS_VLC) {
    return player ? (
      <VideoView player={player} style={style} contentFit={contentFit} nativeControls={false} subtitleStyle={subtitleStyle} surfaceType="textureView" />
    ) : null;
  }
  if (!uri) return null;

  const fitTransform = vlcFitTransform(contentFit, videoSize, winW, winH);
  const vlcAspectRatio = vlcAspectRatioFor(contentFit, winW, winH);

  return (
    <View style={[StyleSheet.absoluteFill, style, { overflow: 'hidden' }]} onLayout={onBoxLayout}>
      {/* Held back for one layout pass until the box has been measured.
          videoAspectRatio only ever applies reliably at the moment a
          player is CREATED — confirmed as a known libVLC limitation, not
          an RN-bridge timing issue — so mounting before the real box size
          is known would build the player with the wrong ratio (the
          window's) and there'd be no reliable way to correct it after.
          That was invisible in fullscreen (its box already IS the window),
          but the mini player has a completely different shape, and it's
          exactly why it always needed a fullscreen-and-back round trip to
          look right — that round trip was the only thing that ever
          recreated the player AFTER its real size was known. Waiting here
          costs one frame and gets it right immediately instead. */}
      {boxSize ? (
        <VLCPlayer
          ref={vlcRef}
          style={[StyleSheet.absoluteFill, { transform: fitTransform }]}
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
      ) : null}
    </View>
  );
}
