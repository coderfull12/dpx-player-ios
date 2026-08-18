/**
 * On-device diagnostic log — a rolling buffer of recent events, visible to
 * the USER via DiagOverlay (src/components/DiagOverlay.js), not just in
 * Metro/adb logcat. Built specifically to chase the intermittent
 * mini->fullscreen "blue screen" bug: it only reproduces on some devices,
 * so a screenshot of what actually happened on THAT device is worth more
 * than guessing from a dev machine that can't reproduce it.
 *
 * Kept deliberately simple: an in-memory ring buffer (survives for the
 * current app session, which is when the bug happens) plus a small
 * AsyncStorage snapshot so the log from the run that just crashed/glitched
 * can still be read after an app restart.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const MAX_ENTRIES = 300;
const STORAGE_KEY = 'dpx_diag_log_v1';
const PERSIST_DEBOUNCE_MS = 800;

let entries = [];
let listeners = [];
let persistTimer = null;

function notify() {
  listeners.forEach((fn) => { try { fn(entries); } catch (e) {} });
}

function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    // Keep the persisted snapshot small — this is a "what just happened"
    // aid for a restart right after a glitch, not a full history.
    const tail = entries.slice(-100);
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(tail)).catch(() => {});
  }, PERSIST_DEBOUNCE_MS);
}

/** Call once at app startup (before anything else logs) to pull in the
 * previous session's tail, in case the app just crashed/restarted. */
export async function loadPersistedLog() {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const prev = JSON.parse(raw);
    if (Array.isArray(prev) && prev.length) {
      entries = [...prev.map((e) => ({ ...e, fromPrevSession: true })), ...entries];
      notify();
    }
  } catch (e) {}
}

/**
 * @param {string} tag  short category, e.g. 'live', 'fullscreen', 'error'
 * @param {string} msg  human-readable message
 * @param {object} [extra] any extra structured data (kept small, JSON-safe)
 */
export function logEvent(tag, msg, extra) {
  const entry = {
    t: Date.now(),
    tag,
    msg,
    extra: extra !== undefined ? safeExtra(extra) : undefined,
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
  // Mirrors to the normal console too — still useful over adb/Metro when
  // available, this doesn't replace that, it just also makes it visible
  // without adb.
  console.log(`[diag:${tag}]`, msg, extra || '');
  notify();
  schedulePersist();
}

function safeExtra(extra) {
  try {
    JSON.stringify(extra);
    return extra;
  } catch (e) {
    return String(extra);
  }
}

export function getEntries() {
  return entries;
}

export function clearLog() {
  entries = [];
  notify();
  AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
}

/** Subscribe to log changes. Returns an unsubscribe function. */
export function subscribe(fn) {
  listeners.push(fn);
  return () => { listeners = listeners.filter((l) => l !== fn); };
}

/** Plain-text dump, newest last — what the overlay shows/lets the user copy. */
export function formatLog() {
  return entries
    .map((e) => {
      const time = new Date(e.t).toLocaleTimeString();
      const prev = e.fromPrevSession ? ' [prev session]' : '';
      const extra = e.extra !== undefined ? ' ' + JSON.stringify(e.extra) : '';
      return `${time}${prev} [${e.tag}] ${e.msg}${extra}`;
    })
    .join('\n');
}
