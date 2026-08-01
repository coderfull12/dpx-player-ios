/**
 * Local user data — favorites, recently watched, and movie resume positions.
 * Persisted in AsyncStorage (per install). Ported from the Windows app's
 * store.js; same shapes, same key naming, just async (AsyncStorage vs
 * localStorage).
 */
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from './api';

async function read(k) { try { const v = await AsyncStorage.getItem(k); return v ? JSON.parse(v) : []; } catch (e) { return []; } }
async function write(k, v) { try { await AsyncStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function safeParse(v) { try { return JSON.parse(v); } catch (e) { return null; } }

// ── Cloud sync ──
// AsyncStorage stays the instant, offline-friendly cache; the DPX API keeps
// the durable copy, one JSON blob per playlist. A playlist belongs to exactly
// one device (MAC), so there is no multi-device merging: on open, whatever the
// server has REPLACES local (that's the reinstall/factory-reset restore, and
// it also stops one playlist's favorites bleeding into another's); afterwards
// every mutation schedules a debounced push of the full local snapshot.
//
// Pushing on every change was the expensive part: a playing movie checkpoints
// its resume position every ~10s, so a 2-hour film alone cost ~720 uploads.
// The phone is the source of truth between syncs, so instead we mark the data
// dirty locally (free) and upload the whole snapshot on a slow timer — plus
// immediately when the app is backgrounded or the playlist closes, so nothing
// is lost if the customer leaves before the timer fires.
const SYNC_EVERY_MS = 10 * 60 * 1000;   // 10 minutes

let syncCtx = null;   // { playlistId, mac } while a playlist is open
let syncTimer = null;
let appStateSub = null;
let dirty = false;    // local data differs from what the server last received

async function dataKeys() {
  try {
    const keys = await AsyncStorage.getAllKeys();
    return keys.filter((k) => k.startsWith('dpx_resume_') || k.startsWith('dpx_lastep_'));
  } catch (e) { return []; }
}

async function snapshot() {
  const resume = {}; const lastep = {};
  const entries = await AsyncStorage.multiGet(await dataKeys());
  for (const [k, v] of entries) {
    const parsed = safeParse(v);
    if (!parsed) continue;
    if (k.startsWith('dpx_resume_')) resume[k.slice('dpx_resume_'.length)] = parsed;
    else lastep[k.slice('dpx_lastep_'.length)] = parsed;
  }
  return { favs: await favs(), recent: await recent(), resume, lastep };
}

/**
 * A local change happened. Costs nothing — it only raises a flag; the phone
 * already has the data. The server hears about it on the next sync.
 */
function markDirty() { dirty = true; }

/** Send the whole local snapshot up, but only if something actually changed. */
async function pushNow() {
  if (!syncCtx || !dirty) return;
  const ctx = syncCtx;
  // Cleared BEFORE the await so a change made mid-flight re-flags itself and
  // gets picked up next tick, rather than being swallowed by this one.
  dirty = false;
  try {
    await api.saveUserData(ctx.playlistId, ctx.mac, await snapshot());
  } catch (e) {
    dirty = true;   // offline or rejected — keep it pending for the next tick
  }
}

function stopTimers() {
  if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
  if (appStateSub) { try { appStateSub.remove(); } catch (e) {} appStateSub = null; }
}

async function restoreFromServer(d) {
  await write('dpx_favs', Array.isArray(d.favs) ? d.favs : []);
  await write('dpx_recent', Array.isArray(d.recent) ? d.recent : []);
  const stale = await dataKeys();
  if (stale.length) { try { await AsyncStorage.multiRemove(stale); } catch (e) {} }
  const pairs = [];
  for (const [k, v] of Object.entries(d.resume || {})) pairs.push(['dpx_resume_' + k, JSON.stringify(v)]);
  for (const [k, v] of Object.entries(d.lastep || {})) pairs.push(['dpx_lastep_' + k, JSON.stringify(v)]);
  if (pairs.length) { try { await AsyncStorage.multiSet(pairs); } catch (e) {} }
}

/**
 * Called when a playlist is opened. Pulls the playlist's watch data from the
 * server and installs it locally; if the server has nothing yet (first sync
 * after this feature, or a brand-new playlist), the current local data is
 * pushed up instead so nothing already on the device is lost.
 */
export async function startSync(playlistId, mac) {
  stopTimers();
  syncCtx = { playlistId, mac };
  dirty = false;

  try {
    const res = await api.getUserData(playlistId, mac);
    const d = res?.data;
    if (d && typeof d === 'object') await restoreFromServer(d);
    else markDirty();   // server has nothing yet — upload what's on the device
  } catch (e) { /* offline — keep local, it'll go up on a later sync */ }

  syncTimer = setInterval(pushNow, SYNC_EVERY_MS);

  // Leaving the app (home button, call, app switcher) is the moment we're most
  // likely to lose unsaved changes, so flush there rather than waiting.
  appStateSub = AppState.addEventListener('change', (next) => {
    if (next !== 'active') pushNow();
  });
}

export function stopSync() {
  pushNow();        // deliberately not awaited — closing shouldn't block on it
  stopTimers();
  syncCtx = null;
}
function idOf(it) { return it.type + ':' + (it.streamId || it.seriesId || it.url || it.name); }
function slim(it) {
  // tvArchive/tvArchiveDuration were dropped here, which meant a channel that
  // has catch-up in its own live category lost the clock icon and Catch Up
  // button the moment it got favorited or watched — Favorites/Recently Viewed
  // showed it as if it had no archive at all.
  return {
    type: it.type, name: it.name, logo: it.logo, url: it.url, streamId: it.streamId, seriesId: it.seriesId, catId: it.catId,
    tvArchive: it.tvArchive, tvArchiveDuration: it.tvArchiveDuration,
  };
}

// ── Favorites ──
export async function favs() { return read('dpx_favs'); }
export async function isFav(it) {
  const list = await favs(); const id = idOf(it);
  return list.some((f) => idOf(f) === id);
}
export async function toggleFav(it) {
  let list = await favs(); const id = idOf(it);
  const i = list.findIndex((f) => idOf(f) === id);
  if (i >= 0) list.splice(i, 1); else list.unshift(slim(it));
  await write('dpx_favs', list.slice(0, 60));
  markDirty();
  return list.some((f) => idOf(f) === id);
}

// ── Recently watched ──
export async function recent() { return read('dpx_recent'); }
export async function addRecent(it) {
  const id = idOf(it);
  let list = (await recent()).filter((f) => idOf(f) !== id);
  list.unshift(slim(it));
  await write('dpx_recent', list.slice(0, 30));
  markDirty();
}
export async function clearRecent() { try { await AsyncStorage.removeItem('dpx_recent'); } catch (e) {} markDirty(); }

// ── Resume (movies only) ──
function rKey(it) { return 'dpx_resume_' + (it.streamId || it.url || it.name); }
export async function setResume(it, pos, dur) {
  try {
    if (pos > 30 && dur && pos < dur - 30) await AsyncStorage.setItem(rKey(it), JSON.stringify({ pos, dur, t: Date.now() }));
    else await AsyncStorage.removeItem(rKey(it));
  } catch (e) {}
  markDirty();
}
export async function getResume(it) {
  try { const v = await AsyncStorage.getItem(rKey(it)); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}
export async function clearResume(it) { try { await AsyncStorage.removeItem(rKey(it)); } catch (e) {} markDirty(); }

// ── Last-watched episode per series ──
// "Watch Season" always opened episode 1 — there was no record anywhere of
// which episode (or position within it) you'd actually last watched. Movies
// only need a resume POSITION because there's just one file; a series also
// needs to remember WHICH episode, since "resume this series" has to pick
// the right one before position even matters.
function lastEpKey(seriesId) { return 'dpx_lastep_' + seriesId; }
export async function setLastEpisode(seriesId, ep) {
  try { await AsyncStorage.setItem(lastEpKey(seriesId), JSON.stringify({ id: ep.id, season: ep.season, episode_num: ep.episode_num })); } catch (e) {}
  markDirty();
}
export async function getLastEpisode(seriesId) {
  try { const v = await AsyncStorage.getItem(lastEpKey(seriesId)); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}

// ── Last-used playlist ──
// Auto-connect used to blindly open playlists[0] on launch, so a user who had
// switched to playlist 2 was silently dumped back on playlist 1 after every
// app restart.
export async function setLastPlaylistId(id) {
  try { await AsyncStorage.setItem('dpx_last_playlist', String(id)); } catch (e) {}
}
export async function getLastPlaylistId() {
  try { return await AsyncStorage.getItem('dpx_last_playlist'); } catch (e) { return null; }
}

// ── Last-watched live channel ──
// The playing channel was only ever held in memory (PlaybackContext's
// lastLiveRef), so it survived Hub ⇄ Live TV but not an app restart —
// reopening the app dropped you on the first channel of the first category
// instead of what you were actually watching. Persisted per playlist, since
// a channel from one playlist is meaningless in another.
//
// Deliberately NOT part of the cloud sync snapshot: it's a device-local "where
// was I" marker, not watch data worth uploading, and a playlist belongs to one
// device anyway. Keeping it out also leaves the synced payload unchanged.
function lastLiveKey(playlistId) { return 'dpx_lastlive_' + playlistId; }
// The open playlist's id, so callers that have no reason to know it (the
// playback context just plays channels) don't have to thread it through.
// startSync sets this when a playlist is opened, before anything can play.
function currentPlaylistId(explicit) {
  return explicit != null ? explicit : (syncCtx ? syncCtx.playlistId : null);
}
export async function setLastLiveChannel(item, playlistId) {
  const plId = currentPlaylistId(playlistId);
  if (plId == null || !item) return;
  try { await AsyncStorage.setItem(lastLiveKey(plId), JSON.stringify(item)); } catch (e) {}
}
export async function getLastLiveChannel(playlistId) {
  const plId = currentPlaylistId(playlistId);
  if (plId == null) return null;
  try {
    const v = await AsyncStorage.getItem(lastLiveKey(plId));
    const parsed = v ? JSON.parse(v) : null;
    // Only useful if it still has what playback needs; a half-written or
    // older-shape entry should read as "nothing remembered", not crash a
    // launch.
    return parsed?.url && parsed?.streamId != null ? parsed : null;
  } catch (e) { return null; }
}

export { idOf };
