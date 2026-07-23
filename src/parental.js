/**
 * Parental PIN — adult-content gate. Same detection + defaults as the
 * Windows app: Xtream's is_adult flag when present, else a keyword match on
 * the category/item name. Default PIN 0000, unlocks for the rest of the
 * running app session once entered correctly (resets when the app is fully
 * closed and relaunched, since this lives in a React Context that's
 * recreated from scratch on cold start).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export const ADULT_RE = /adult|xxx|\+18|18\+|erotic|for adults/i;

export async function getParentalPin() {
  try { return (await AsyncStorage.getItem('dpx_parental_pin')) || '0000'; } catch (e) { return '0000'; }
}
export async function setParentalPin(pin) {
  try { await AsyncStorage.setItem('dpx_parental_pin', pin); } catch (e) {}
}
export async function hasCustomPin() {
  try { return !!(await AsyncStorage.getItem('dpx_parental_pin')); } catch (e) { return false; }
}

export function categoryIsAdult(rawCat) {
  if (!rawCat) return false;
  if (rawCat.is_adult === '1' || rawCat.is_adult === 1) return true;
  return ADULT_RE.test(rawCat.category_name || '');
}
export function itemIsAdult(it) {
  if (!it) return false;
  if (it.isAdult) return true;
  return ADULT_RE.test(it.name || '');
}
