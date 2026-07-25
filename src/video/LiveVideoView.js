import React, { useMemo, useRef } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { VideoView } from 'expo-video';
import { VLCPlayer } from 'react-native-vlc-media-player';
import { vlcSubtitleInitOptions } from '../subtitleStyle';

export const IS_VLC = Platform.OS === 'ios';

// expo-video's `contentFit` values ('contain'/'cover'/'fill') map straight
// onto VLC's `resizeMode` values of the same names — no translation needed.
//
// `onError` fires once per failed load, same trigger point PlaybackContext's
// fallback-retry chain already reacts to on Android via the expo-video
// player's statusChange. `onLoad`/`audioTrackId`/`subtitleTrackId` are the
// VLC-only track-selection path (Stage 2): the fullscreen live screen reads
// tracks from onLoad and passes the chosen numeric ids back down. They're
// no-ops on the expo-video side (Android drives tracks off the player
// object directly), and the mini player just omits them entirely.
export default function LiveVideoView({ player, uri, headers, playing, onError, onLoad, audioTrackId, subtitleTrackId, style, contentFit, subtitleStyle }) {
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
    if (onLoad) onLoad(e);
  }
  React.useEffect(() => () => clearTimeout(enforceTrackTimer.current), []);

  if (!IS_VLC) {
    return player ? (
      <VideoView player={player} style={style} contentFit={contentFit} nativeControls={false} subtitleStyle={subtitleStyle} />
    ) : null;
  }
  if (!uri) return null;
  return (
    <VLCPlayer
      ref={vlcRef}
      style={[StyleSheet.absoluteFill, style]}
      source={source}
      paused={!playing}
      resizeMode={contentFit === 'contain' ? 'contain' : contentFit === 'cover' ? 'cover' : 'fill'}
      autoplay
      playInBackground
      onError={onError}
      onLoad={handleLoad}
      audioTrack={audioTrackId != null ? audioTrackId : undefined}
      textTrack={subtitleTrackId != null ? subtitleTrackId : -1}
    />
  );
}
