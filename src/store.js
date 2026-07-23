/**
 * Local user data — favorites, recently watched, and movie resume positions.
 * Persisted in AsyncStorage (per install). Ported from the Windows app's
 * store.js; same shapes, same key naming, just async (AsyncStorage vs
 * localStorage).
 */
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
let syncCtx = null;   // { playlistId, mac } while a playlist is open
let pushTimer = null;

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

function schedulePush() {
  if (!syncCtx) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    const ctx = syncCtx;
    if (!ctx) return;
    try { await api.saveUserData(ctx.playlistId, ctx.mac, await snapshot()); } catch (e) { /* offline — next mutation retries */ }
  }, 3000);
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
  syncCtx = { playlistId, mac };
  try {
    const res = await api.getUserData(playlistId, mac);
    const d = res?.data;
    if (d && typeof d === 'object') await restoreFromServer(d);
    else schedulePush();
  } catch (e) { /* offline — keep local, push on next mutation */ }
}

export function stopSync() { syncCtx = null; clearTimeout(pushTimer); }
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
  schedulePush();
  return list.some((f) => idOf(f) === id);
}

// ── Recently watched ──
export async function recent() { return read('dpx_recent'); }
export async function addRecent(it) {
  const id = idOf(it);
  let list = (await recent()).filter((f) => idOf(f) !== id);
  list.unshift(slim(it));
  await write('dpx_recent', list.slice(0, 30));
  schedulePush();
}
export async function clearRecent() { try { await AsyncStorage.removeItem('dpx_recent'); } catch (e) {} schedulePush(); }

// ── Resume (movies only) ──
function rKey(it) { return 'dpx_resume_' + (it.streamId || it.url || it.name); }
export async function setResume(it, pos, dur) {
  try {
    if (pos > 30 && dur && pos < dur - 30) await AsyncStorage.setItem(rKey(it), JSON.stringify({ pos, dur, t: Date.now() }));
    else await AsyncStorage.removeItem(rKey(it));
  } catch (e) {}
  schedulePush();
}
export async function getResume(it) {
  try { const v = await AsyncStorage.getItem(rKey(it)); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}
export async function clearResume(it) { try { await AsyncStorage.removeItem(rKey(it)); } catch (e) {} schedulePush(); }

// ── Last-watched episode per series ──
// "Watch Season" always opened episode 1 — there was no record anywhere of
// which episode (or position within it) you'd actually last watched. Movies
// only need a resume POSITION because there's just one file; a series also
// needs to remember WHICH episode, since "resume this series" has to pick
// the right one before position even matters.
function lastEpKey(seriesId) { return 'dpx_lastep_' + seriesId; }
export async function setLastEpisode(seriesId, ep) {
  try { await AsyncStorage.setItem(lastEpKey(seriesId), JSON.stringify({ id: ep.id, season: ep.season, episode_num: ep.episode_num })); } catch (e) {}
  schedulePush();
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

export { idOf };
