/**
 * Xtream Codes API client — ported from the Windows/Tizen apps. Lazy-loads
 * categories & streams on demand so large playlists stay fast.
 */
import { USER_AGENT } from './config';

let _base, _user, _pass;
let _streamFormat = 'default'; // 'default' | 'ts' | 'm3u8' — set from Settings

export function setStreamFormat(fmt) { _streamFormat = fmt || 'default'; }
export function getStreamFormat() { return _streamFormat; }

export function init(base, username, password) {
  _base = base.replace(/\/$/, '');
  _user = username;
  _pass = password;
}

function apiUrl(action, extra) {
  // `_ts` busts any HTTP-level caching (Android's OkHttp fetch layer will
  // happily serve a stale response for an identical URL — e.g. account info
  // like active_cons/max_connections — if the panel doesn't send its own
  // Cache-Control headers, which most Xtream panels don't).
  return `${_base}/player_api.php?username=${encodeURIComponent(_user)}&password=${encodeURIComponent(_pass)}&action=${action}${extra ? '&' + extra : ''}&_ts=${Date.now()}`;
}

// Deliberately XMLHttpRequest, NOT fetch(). Expo SDK's global `fetch` now
// resolves to a newer native module (expo.modules.fetch) — confirmed via a
// real crash log pulled off a 1GB-RAM Technicolor box: get_live_streams for
// a big category came back as a ~12.6MB response, and that module's own
// byte→String conversion threw a hard, uncatchable OutOfMemoryError with
// the heap already nearly exhausted (720KB free of a ~128MB cap). Competitor
// IPTV apps hitting the same panel/category don't crash, which points at
// this specific native module's allocation pattern rather than the payload
// being inherently too big for the device. XMLHttpRequest uses React
// Native's original OkHttp-bridge networking path instead — the same one
// virtually every non-Expo-fetch app (very likely including those
// competitors) relies on for exactly this kind of large-JSON API response.
function get(url) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.setRequestHeader('User-Agent', USER_AGENT);
    xhr.timeout = 30000;
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) { reject(new Error(`request failed: HTTP ${xhr.status}`)); return; }
      try { resolve(JSON.parse(xhr.responseText)); }
      catch (e) { reject(new Error(`bad response body: ${e.message} — first 200 chars: ${(xhr.responseText || '').slice(0, 200)}`)); }
    };
    xhr.onerror = () => reject(new Error(`network-level request failed (status ${xhr.status}) — connection never completed — url was: ${url}`));
    xhr.ontimeout = () => reject(new Error('request timed out'));
    xhr.send();
  });
}

export function parseUrl(url) {
  try {
    const u = new URL(url);
    const username = u.searchParams.get('username');
    const password = u.searchParams.get('password');
    if (!username || !password) return null;
    return { base: `${u.protocol}//${u.host}`, username, password };
  } catch (e) { return null; }
}

export function getInfo() { return get(apiUrl('')); }
export function getCategories(type) {
  const action = type === 'live' ? 'get_live_categories' : type === 'movies' ? 'get_vod_categories' : 'get_series_categories';
  return get(apiUrl(action));
}
export function getStreams(type, catId) {
  const action = type === 'live' ? 'get_live_streams' : type === 'movies' ? 'get_vod_streams' : 'get_series';
  return get(apiUrl(action, catId ? 'category_id=' + encodeURIComponent(catId) : ''));
}
export function getSeriesInfo(seriesId) { return get(apiUrl('get_series_info', 'series_id=' + encodeURIComponent(seriesId))); }
export function getVodInfo(vodId) { return get(apiUrl('get_vod_info', 'vod_id=' + encodeURIComponent(vodId))); }

/**
 * Full EPG table for a channel (past + future programmes). Unlike get_short_epg
 * this includes already-finished programmes, which is what catch-up needs.
 */
export function getSimpleDataTable(streamId) {
  return get(apiUrl('get_simple_data_table', 'stream_id=' + encodeURIComponent(streamId)));
}

/** Xtream timeshift wants the start time as `YYYY-MM-DD:HH-MM` (server local time). */
function timeshiftStamp(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}:${p(date.getHours())}-${p(date.getMinutes())}`;
}

/**
 * Catch-up (archive) playback URL for a past programme.
 * @param streamId    live stream id
 * @param startDate   Date the programme started
 * @param durationMin programme length in minutes
 */
export function buildTimeshiftUrl(streamId, startDate, durationMin) {
  return `${_base}/timeshift/${_user}/${_pass}/${Math.max(1, Math.round(durationMin))}/${timeshiftStamp(startDate)}/${streamId}.ts`;
}

function isAdultFlag(raw) { return raw.is_adult === '1' || raw.is_adult === 1 || raw.is_adult === true; }

// Confirmed against a real panel (curl, bypassing the app entirely):
//   /user/pass/id           -> 302 (works — the extension-less "auto" form)
//   /live/user/pass/id.ts   -> 302 (works — standard Xtream live path)
//   /live/user/pass/id.m3u8 -> 302 (works)
//   /user/pass/id.ts        -> 404 (an extension WITHOUT the /live/ segment)
// An explicit container extension only resolves under the /live/ path
// segment on this panel — appending .ts/.m3u8 to the bare path (no /live/)
// 404s outright. That's the standard Xtream Codes convention generally, not
// something specific to one panel, so both the default builder and the
// fallback-retry builder below need the /live/ segment whenever ext is set.
export function buildUrl(type, stream) {
  if (type === 'live') {
    // iOS used to force .m3u8 here because AVFoundation (expo-video's iOS
    // engine) refused this panel's raw .ts delivery outright — see git
    // history / PlaybackContext's video layer for the real device error.
    // Now that iOS plays through VLC (src/video) instead of AVFoundation,
    // that restriction no longer applies: VLC's own demuxer doesn't care
    // about the server's missing Content-Length the way AVFoundation did,
    // so both platforms use the same default again.
    const ext = _streamFormat === 'ts' ? '.ts' : _streamFormat === 'm3u8' ? '.m3u8' : '';
    return ext
      ? `${_base}/live/${_user}/${_pass}/${stream.stream_id}${ext}`
      : `${_base}/${_user}/${_pass}/${stream.stream_id}`;
  }
  if (type === 'movies') {
    const ext = stream.container_extension ? '.' + stream.container_extension : '.mkv';
    return `${_base}/movie/${_user}/${_pass}/${stream.stream_id}${ext}`;
  }
  return 'series:' + stream.series_id;
}
// Rebuild a live URL with a SPECIFIC extension, bypassing the user's format
// setting — used for the playback-error fallback chain in PlaybackContext:
// if the normal choice fails to decode, try the other raw container before
// giving up on the channel entirely. Always used WITH an extension, so
// always needs the /live/ segment (see buildUrl comment above).
export function buildLiveUrlWithExt(streamId, ext) {
  return `${_base}/live/${_user}/${_pass}/${streamId}${ext}`;
}

export function buildEpisodeUrl(ep) {
  const ext = ep.container_extension ? '.' + ep.container_extension : '.mp4';
  return `${_base}/series/${_user}/${_pass}/${ep.id}${ext}`;
}

// Some panels return the episode's OWN title already prefixed with the full
// series name (e.g. ep.title = "EN - Show Name - S01E01 - The Hunter
// Comes..." for a series literally named "EN - Show Name") — on those,
// blindly prepending seriesName again (the normal "SeriesName — EpTitle"
// format) doubled it in the player's title bar. Detect that case and just
// use the episode's own title as-is; everywhere else still gets the usual
// "SeriesName — EpTitle" the display was designed around.
export function episodeDisplayName(seriesName, epTitle) {
  const name = (seriesName || '').trim();
  const title = (epTitle || '').trim();
  if (!title) return name;
  if (!name) return title;
  if (title.toLowerCase().startsWith(name.toLowerCase())) return title;
  return `${name} — ${title}`;
}

export function normalize(raw, type) {
  const cat = String(raw.category_id || '');
  const adult = isAdultFlag(raw);
  if (type === 'live') {
    return { name: raw.name || 'Unknown', logo: raw.stream_icon || '', url: buildUrl('live', raw),
      streamId: String(raw.stream_id), type: 'live', catId: cat, isAdult: adult,
      num: raw.num != null ? raw.num : null,
      // Catch-up / archive support (server-provided)
      tvArchive: raw.tv_archive === 1 || raw.tv_archive === '1',
      tvArchiveDuration: Number(raw.tv_archive_duration) || 0 };
  }
  if (type === 'movies') {
    return { name: raw.name || 'Unknown', logo: raw.stream_icon || '', url: buildUrl('movies', raw),
      streamId: String(raw.stream_id), type: 'movie', catId: cat, isAdult: adult };
  }
  return { name: raw.name || 'Unknown', logo: raw.cover || raw.stream_icon || '', url: buildUrl('series', raw),
    streamId: String(raw.series_id || raw.stream_id), type: 'series', seriesId: raw.series_id, catId: cat, isAdult: adult };
}

export function creds() { return { base: _base, username: _user, password: _pass }; }

// TV Guide (now/next) for a live channel — same Xtream short-EPG endpoint the
// Windows/Tizen apps use.
export function getShortEpg(streamId) {
  return get(apiUrl('get_short_epg', 'stream_id=' + encodeURIComponent(streamId) + '&limit=6'));
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Base64 → UTF-8 string decode, used for EPG titles (Xtream servers send them
 * base64-encoded). Implemented in plain JS rather than relying on a global
 * `atob` — Hermes (React Native's JS engine) doesn't guarantee one exists.
 */
export function decodeB64(str) {
  try {
    const clean = String(str || '').replace(/[^A-Za-z0-9+/]/g, '');
    const bytes = [];
    let buffer = 0, bits = 0;
    for (let i = 0; i < clean.length; i++) {
      const c = B64_CHARS.indexOf(clean[i]);
      if (c === -1) continue;
      buffer = (buffer << 6) | c;
      bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push((buffer >> bits) & 0xff); }
    }
    let result = '', i = 0;
    while (i < bytes.length) {
      const b1 = bytes[i++];
      if (b1 < 0x80) { result += String.fromCharCode(b1); continue; }
      const b2 = bytes[i++] || 0;
      if ((b1 & 0xe0) === 0xc0) { result += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f)); continue; }
      const b3 = bytes[i++] || 0;
      if ((b1 & 0xf0) === 0xe0) { result += String.fromCharCode(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)); continue; }
      const b4 = bytes[i++] || 0;
      const cp = ((b1 & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f);
      result += String.fromCodePoint(cp);
    }
    return result;
  } catch (e) {
    return str || '';
  }
}
