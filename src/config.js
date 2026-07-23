/**
 * DPX PLAYER (iOS) — app configuration.
 *
 * Mirrors the Windows/Tizen apps' backend contract. The API key ships inside
 * the app bundle just like on every other DPX client (TV apps have zero
 * secrecy either) — it identifies "this is a DPX client", not a per-user
 * secret; real access control happens via the device MAC/key check below.
 */
import { Platform } from 'react-native';

export const API_BASE = 'https://dpxplayer.com/api';
export const PORTAL_URL = 'https://dpxplayer.com';
export const API_KEY = 'dpx_9Iarhnbx0mJRVaxMmctSMuokUSiZvy8IySX7ZEV3EqEjJzmc';
// Reported to the backend on device registration. Same codebase runs on both
// iOS and Android, so derive it at runtime instead of hardcoding.
export const PLATFORM = Platform.OS === 'android' ? 'android' : 'ios';
// Sent as the User-Agent header on every request this app makes — to the DPX
// backend, to the IPTV panel's Xtream API, and on the video stream requests
// themselves. Some Xtream panels whitelist/track clients by User-Agent, so
// every outgoing request needs to identify itself the same way.
export const USER_AGENT = `dpx-${PLATFORM}`;
export const REQUEST_TIMEOUT_MS = 15000;
// Shown in the Hub + Settings → About. Keep in sync with app.json "version".
export const APP_VERSION = '1.0.0';

export const COLORS = {
  bg: '#0a1626',
  bg2: '#0d1d31',
  card: '#13253c',
  card2: '#172c48',
  border: 'rgba(255,255,255,0.09)',
  text: '#f2f5fa',
  text2: '#c2cadb',
  muted: '#8592a8',
  gold: '#FFC01F',
  goldDeep: '#E0A200',
  blue: '#2f80e0',
  green: '#35c26b',
  red: '#f0524b',
};
