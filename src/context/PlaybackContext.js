import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useVideoPlayer, setRecordingFolderUri } from 'expo-video';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Store from '../store';
import * as Xtream from '../xtream';
import { USER_AGENT } from '../config';
import { IS_VLC } from '../video/LiveVideoView';
import { logEvent } from '../utils/diagLog';

// Same key SettingsScreen.js writes to when the user picks a custom folder.
export const RECORDING_FOLDER_KEY = 'dpx_recording_folder_uri';

// Container fallback order tried when a channel fails to decode — .ts first
// (see xtream.js buildUrl comment: it's the reliable default), then HLS
// repackaging, in case the specific channel's encoder only behaves with one
// of the two. Competitor IPTV apps get their "plays anything" reputation
// from exactly this kind of retry chain, not a smarter player underneath.
// Same order on both platforms now — iOS plays through VLC (src/video),
// which doesn't have AVFoundation's aversion to this panel's raw .ts.
const FALLBACK_EXTS = ['.ts', '.m3u8'];

/**
 * Global LIVE playback — a single shared expo-video player that lives ABOVE the
 * screens, so a channel keeps playing when you navigate away from Live TV (to
 * the Hub, Settings, etc.) exactly like the Windows app's mini player. The
 * player object outlives any individual VideoView: when the Live TV screen's
 * mini view unmounts, audio keeps going (staysActiveInBackground), and the
 * fullscreen live view binds to this SAME player so opening/closing fullscreen
 * never restarts the stream.
 *
 * VOD (movies/series) does NOT use this — those get their own per-screen player
 * in PlayerScreen with resume support.
 */
const PlaybackContext = createContext(null);

function extOf(url) {
  const m = /\.(ts|m3u8)(\?|$)/i.exec(url || '');
  return m ? '.' + m[1].toLowerCase() : '';
}

export function PlaybackProvider({ children }) {
  const [liveItem, setLiveItem] = useState(null);
  const [liveList, setLiveList] = useState([]); // current category's channels, for prev/next in fullscreen
  // True once every fallback container has failed for the CURRENT channel —
  // lets the player screen show "this channel won't play" instead of just
  // sitting on a frozen/black frame with no feedback.
  const [playError, setPlayError] = useState(false);
  // Last channel that was played — persists through stopLive so returning to
  // Live TV can resume it. (Not cleared when leaving the section.)
  const lastLiveRef = useRef(null);
  const liveItemRef = useRef(null);
  useEffect(() => { liveItemRef.current = liveItem; }, [liveItem]);
  // Which fallback containers are still untried for the channel currently
  // loading/playing — reset on every genuinely new channel, consumed one at a
  // time as the statusChange listener below reacts to playback errors.
  const retryRef = useRef({ streamId: null, remaining: [] });
  // One shared player so the stream survives mini ⇄ fullscreen transitions —
  // but playback STOPS when the user leaves the Live TV section (screens call
  // stopLive), and does not continue when the app is backgrounded. Still
  // created unconditionally on iOS too (hooks can't be called conditionally)
  // but simply never rendered into a <VideoView> there — see LiveVideoView.
  const player = useVideoPlayer(null);

  // expo-video's Android default buffers up to 50s ahead of the current
  // playback position (ExoPlayer's DefaultLoadControl.DEFAULT_MAX_BUFFER_MS)
  // — fine for smooth playback, but it means live recording (which tees
  // bytes at the network layer, not the display layer — see TeeDataSource.kt)
  // captures whatever's CURRENTLY DOWNLOADING, which can run 30+ seconds
  // ahead of what's actually on screen. Confirmed by direct measurement: a
  // recording meant to start at a known game-clock time started ~31s later
  // in the broadcast than intended. Capping the forward buffer to a few
  // seconds (still enough to absorb normal network jitter) shrinks that gap
  // dramatically, and is a genuine improvement to channel-zap latency too —
  // no downside for VOD, which uses its own separate per-screen player in
  // PlayerScreen and isn't affected by this.
  useEffect(() => {
    try {
      player.bufferOptions = { preferredForwardBufferDuration: 6, minBufferForPlayback: 2 };
    } catch (e) { /* iOS: player object exists but is unused (VLC plays instead) — this can throw harmlessly there */ }
  }, [player]);

  // Restore the user's recording-folder choice once per app process — the
  // native side (TeeDataSource.kt) doesn't persist this across restarts on
  // its own, AsyncStorage is the real source of truth. No-op on iOS.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    AsyncStorage.getItem(RECORDING_FOLDER_KEY).then((uri) => {
      try { setRecordingFolderUri(uri || null); } catch (e) {}
    });
  }, []);

  // iOS plays through VLC instead (LiveVideoView/../video), which has no
  // persistent "player object" to hand around the way expo-video does — VLC
  // is driven by props on a mounted component. These three hold the same
  // "what's currently loading" state expo-video's player object carries
  // internally, so LivePlayerScreen/MiniPlayerPanel can drive their own
  // <VLCPlayer> from it. NOT used on Android (player object covers it).
  const [liveUri, setLiveUri] = useState(null);
  const [liveHeaders, setLiveHeaders] = useState(null);
  const [livePlaying, setLivePlaying] = useState(true);
  // iOS/VLC only: has the CURRENT liveUri actually produced a frame yet
  // (reportLiveLoaded, wired to LiveVideoView's onLoad)? Reset false on every
  // new attempt. Exists to fix a real intermittent bug: VLC occasionally
  // never starts a fresh channel (native player init race — same tap works
  // fine the next time), which used to look like "stuck black screen until
  // I switch to another channel and back". That workaround only worked
  // because switching away made the channel genuinely different, so the
  // sameChannel skip below didn't apply on the way back. See its use there.
  const liveLoadedRef = useRef(false);

  function playLive(item, list) {
    if (!item?.url) return;
    // Same channel already playing → just update the list (this is exactly
    // the resume-last-channel case: Browse plays it immediately for a fast
    // start, then loads its category and calls playLive again to backfill
    // liveList for the fullscreen channel panel). Restarting player.replace
    // here would re-buffer a stream that's already playing fine.
    //
    // EXCEPT when the last attempt on this exact channel ended in playError,
    // OR (iOS/VLC) never actually produced a frame — both are exactly the
    // "reselect the same channel to retry" path, which used to silently
    // no-op here because it looked identical to "already playing fine".
    const sameChannel = liveItem && Store.idOf(liveItem) === Store.idOf(item);
    Store.addRecent(item);
    lastLiveRef.current = item;
    // Also persisted, so "where I was" survives the app being closed, not
    // just navigation within a session. Fire-and-forget: nothing here waits
    // on storage, and a failed write only costs the resume hint.
    Store.setLastLiveChannel(item);
    setLiveItem(item);
    if (list) setLiveList(list);
    const willSkip = sameChannel && !playError && (!IS_VLC || liveLoadedRef.current);
    console.log('[DPX live] playLive', item.name, 'sameChannel=', sameChannel, 'playError=', playError,
      'liveLoaded=', liveLoadedRef.current, '=> willSkip=', willSkip);
    logEvent('live', 'playLive: ' + item.name, { sameChannel, playError, willSkip });
    if (willSkip) return;
    setPlayError(false);
    liveLoadedRef.current = false;
    retryRef.current = { streamId: item.streamId, remaining: FALLBACK_EXTS.filter((e) => e !== extOf(item.url)) };
    // headers here reach the actual stream request, not just the Xtream API
    // calls — the panel needs to see the same User-Agent on both.
    const headers = { 'User-Agent': USER_AGENT };
    if (IS_VLC) {
      console.log('[DPX live] setting liveUri to', item.url);
      setLiveUri(item.url);
      setLiveHeaders(headers);
      setLivePlaying(true);
    } else {
      player.replace({ uri: item.url, headers });
      player.play();
    }
  }

  function reportLiveLoaded() { console.log('[DPX live] reportLiveLoaded fired'); liveLoadedRef.current = true; }

  // Playback-error fallback chain: a channel that fails to decode on its
  // first-choice container gets retried on the next one automatically before
  // the user ever sees a failure — this is the bulk of why competitor apps
  // "play anything" and this one didn't. Only kicks in for LIVE items; VOD
  // (movies/series) has its own player in PlayerScreen and isn't affected.
  // Android: driven by the shared player's own statusChange event. iOS: the
  // mounted <VLCPlayer>'s onError calls reportLiveError() below directly,
  // since VLC has no equivalent global player-object event to listen to.
  useEffect(() => {
    if (IS_VLC) return;
    const sub = player.addListener('statusChange', ({ status }) => {
      if (status !== 'error') return;
      const item = liveItemRef.current;
      logEvent('live', 'player statusChange: error', { channel: item?.name });
      if (!item?.streamId) return;
      const retry = retryRef.current;
      if (retry.streamId !== item.streamId) return; // stale event from a channel we've already left
      if (!retry.remaining.length) { setPlayError(true); return; }
      const ext = retry.remaining.shift();
      const url = Xtream.buildLiveUrlWithExt(item.streamId, ext);
      player.replace({ uri: url, headers: { 'User-Agent': USER_AGENT } });
      player.play();
    });
    return () => sub.remove();
  }, [player]);

  function reportLiveError() {
    const item = liveItemRef.current;
    console.log('[DPX live] reportLiveError fired for', item?.name);
    logEvent('live', 'reportLiveError fired', { channel: item?.name });
    if (!item?.streamId) return;
    const retry = retryRef.current;
    if (retry.streamId !== item.streamId) return; // stale event from a channel we've already left
    if (!retry.remaining.length) { console.log('[DPX live] out of fallbacks, showing playError'); setPlayError(true); return; }
    const ext = retry.remaining.shift();
    liveLoadedRef.current = false;
    console.log('[DPX live] retrying with ext', ext);
    setLiveUri(Xtream.buildLiveUrlWithExt(item.streamId, ext));
    setLiveHeaders({ 'User-Agent': USER_AGENT });
    setLivePlaying(true);
  }

  function stopLive() {
    setLiveItem(null);
    setLiveList([]);
    setPlayError(false);
    retryRef.current = { streamId: null, remaining: [] };
    setLiveUri(null);
    setLivePlaying(false);
    try { player.pause(); player.replace(null); } catch (e) { /* ignore */ }
  }

  /**
   * Forget the last-played channel entirely — called when switching to a
   * DIFFERENT playlist. stopLive() alone isn't enough: it clears the live
   * player but deliberately leaves lastLiveRef so returning to Live TV within
   * the SAME playlist resumes where you left off. That's correct within one
   * playlist, but it meant switching playlists still auto-resumed a channel
   * that belongs to the playlist you just left — each playlist needs to start
   * fresh, with no memory of another playlist's last channel.
   */
  function forgetLive() {
    lastLiveRef.current = null;
    stopLive();
  }

  function getLastLive() { return lastLiveRef.current; }

  function playAdjacent(dir) {
    if (!liveItem || !liveList.length) return;
    const idx = liveList.findIndex((c) => Store.idOf(c) === Store.idOf(liveItem));
    if (idx === -1) return;
    const next = liveList[(idx + dir + liveList.length) % liveList.length];
    playLive(next, liveList);
  }

  // Stop cleanly if the whole provider ever unmounts (e.g. sign-out / lock).
  useEffect(() => () => { try { player.pause(); } catch (e) {} }, [player]);

  // Stable callback identities — see the long note in BrowseContext. These are
  // called from player screens' effects; handing out a fresh identity on every
  // provider render is what let a screen's effect re-fire in a loop.
  const implRef = useRef({});
  implRef.current = { reportLiveError, reportLiveLoaded, playLive, stopLive, forgetLive, playAdjacent, getLastLive };

  const actions = useMemo(() => ({
    reportLiveError:  (...a) => implRef.current.reportLiveError(...a),
    reportLiveLoaded: (...a) => implRef.current.reportLiveLoaded(...a),
    playLive:         (...a) => implRef.current.playLive(...a),
    stopLive:         (...a) => implRef.current.stopLive(...a),
    forgetLive:       (...a) => implRef.current.forgetLive(...a),
    playAdjacent:     (...a) => implRef.current.playAdjacent(...a),
    getLastLive:      (...a) => implRef.current.getLastLive(...a),
  }), []);

  const value = useMemo(
    () => ({ player, liveUri, liveHeaders, livePlaying, liveItem, liveList, playError, ...actions }),
    [player, liveUri, liveHeaders, livePlaying, liveItem, liveList, playError, actions]
  );

  return (
    <PlaybackContext.Provider value={value}>
      {children}
    </PlaybackContext.Provider>
  );
}

export function usePlayback() {
  const ctx = useContext(PlaybackContext);
  if (!ctx) throw new Error('usePlayback must be used within PlaybackProvider');
  return ctx;
}
