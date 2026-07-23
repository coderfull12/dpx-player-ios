/**
 * Backend API client — same contract as the Windows/Tizen apps' device API.
 */
import { API_BASE, API_KEY, PLATFORM, USER_AGENT, REQUEST_TIMEOUT_MS } from './config';

async function request(method, endpoint, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let res;
  try {
    res = await fetch(API_BASE + endpoint, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-App-Key': API_KEY,
        'User-Agent': USER_AGENT,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    throw { error: e.name === 'AbortError' ? 'Request timed out.' : 'Network error. Check your connection.', code: 'NETWORK', status: 0 };
  }
  clearTimeout(timer);

  let json = {};
  try { json = await res.json(); }
  catch (e) { throw { error: 'Invalid server response.', code: 'BAD_RESPONSE', status: res.status }; }

  if (!res.ok) throw { error: json.error || 'Request failed.', code: json.code || 'ERROR', status: res.status };
  return json;
}

export function registerDevice(mac, deviceName) {
  return request('POST', '/device/register', { mac, platform: PLATFORM, device_name: deviceName || null });
}
export function checkDevice(mac) {
  return request('POST', '/device/check', { mac });
}
export function getPlaylists(mac) {
  return request('GET', '/device/' + encodeURIComponent(mac) + '/playlists', null);
}
export function getPlaylistUrl(playlistId, mac, pin) {
  return request('POST', '/device/playlist/' + playlistId + '/url', { mac, pin: pin || null });
}

// ── Watch-data sync (favorites / recently viewed / resume positions) ──
// One JSON blob per playlist, stored server-side so it survives uninstall /
// factory reset. The server cascade-deletes it with the playlist.
export function getUserData(playlistId, mac) {
  return request('GET', '/device/playlist/' + playlistId + '/userdata?mac=' + encodeURIComponent(mac), null);
}
export function saveUserData(playlistId, mac, data) {
  return request('POST', '/device/playlist/' + playlistId + '/userdata', { mac, data });
}
