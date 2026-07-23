/**
 * Subtitle appearance (size + background) — persisted once, shared by the
 * VOD player and the Live TV player so a choice made in one carries into the
 * other. expo-video has no built-in control for this at all (it only ever
 * reads Android's OS-level accessibility captioning settings); the native
 * side of this feature is a small patch (patches/expo-video+*.patch) that
 * adds a `subtitleStyle` prop to VideoView for exactly this purpose.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'dpx_subtitle_style';
const DEFAULT = { sizeScale: 1, background: 'semi' };

// Synchronous in-memory mirror of the stored style. Player screens must know
// the style at FIRST render: on iOS it's baked into the VLC player's init
// options, so learning it a beat later (async AsyncStorage read resolving
// after mount) changed the source and forced a native stream reload right
// after every single open — movies and fullscreen live both. Primed at app
// start (see App.js) and kept current by get/set below, so screens can start
// with the real value immediately and never trigger that reload.
let _cached = { ...DEFAULT };

export function getCachedSubtitleStyle() { return _cached; }

export async function getSubtitleStyle() {
  try {
    const v = await AsyncStorage.getItem(KEY);
    _cached = v ? { ...DEFAULT, ...JSON.parse(v) } : { ...DEFAULT };
  } catch (e) { _cached = { ...DEFAULT }; }
  return _cached;
}

export async function setSubtitleStyle(style) {
  _cached = { ...DEFAULT, ...style };
  try { await AsyncStorage.setItem(KEY, JSON.stringify(style)); } catch (e) {}
}

export const SIZE_OPTS = [
  { value: 0.8, label: 'S' },
  { value: 1, label: 'M' },
  { value: 1.3, label: 'L' },
  { value: 1.6, label: 'XL' },
];

export const BG_OPTS = ['none', 'semi', 'solid'];

// iOS/VLC has no `subtitleStyle` prop — it renders subtitles through libVLC's
// own "freetype" text renderer, which is only configurable via libvlc command
// -line options passed at player-init time (there's no live/runtime setter).
// That means applying a style change means re-creating the VLCPlayer (a
// `source` prop change), unlike Android's instant native prop update — the
// callers handle that (re-seeking VOD back to where it was).
// `--freetype-rel-fontsize` is inverted (smaller number = bigger text); 16 is
// libVLC's own "Normal" default, so dividing it by our scale keeps M at 16.
export function vlcSubtitleInitOptions(style) {
  const s = { ...DEFAULT, ...style };
  const relSize = Math.round(16 / (s.sizeScale || 1));
  const bgOpacity = s.background === 'solid' ? 255 : s.background === 'none' ? 0 : 128;
  return [`--freetype-rel-fontsize=${relSize}`, `--freetype-background-opacity=${bgOpacity}`];
}
