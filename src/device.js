/**
 * Device identity — a stable pseudo-MAC that must stay the SAME for a given
 * physical device forever, including across app uninstall/reinstall, because
 * the backend ties activation/licensing to it.
 *
 * iOS/Android both block real WiFi MAC access (fixed placeholder since ~2015),
 * so this derives a locally-administered pseudo-MAC instead. The hard part is
 * surviving a reinstall, and the reliable mechanism differs per platform:
 *
 *  - iOS: the Keychain (via expo-secure-store) persists across uninstall/
 *    reinstall. identifierForVendor does NOT when this is the vendor's only
 *    app — deleting it drops the last vendor app, so a reinstall mints a NEW
 *    IDFV. That's exactly why an IDFV-derived MAC changed between installs.
 *    So on iOS the Keychain-stored value is the source of truth.
 *  - Android: SharedPreferences (what SecureStore uses there) are wiped on
 *    uninstall, but ANDROID_ID stays stable across reinstall as long as the
 *    package name + signing key are unchanged. So on Android re-deriving from
 *    ANDROID_ID reproduces the same value even with storage wiped.
 *
 * Unified order below covers both: read stored value first (Keychain on iOS
 * survives reinstall; on Android it at least survives restarts), then migrate
 * any legacy AsyncStorage-only value, then derive from the OS identifier
 * (stable on Android; first-run-only on iOS since the Keychain read above
 * would have caught a returning iOS device), then random as a last resort —
 * and persist whatever we end up with to BOTH stores so it's locked in.
 */
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import * as Application from 'expo-application';

const KEY = 'dpx_device_mac';

function bytesToMac(bytes) {
  const b = bytes.slice();
  // Set the locally-administered + unicast bits (standard practice for
  // generated MACs, avoids colliding with real vendor-assigned addresses).
  b[0] = (b[0] & 0xfe) | 0x02;
  return b.map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

async function derivePseudoMac(seed) {
  const hex = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, seed);
  const bytes = [];
  for (let i = 0; i < 12; i += 2) bytes.push(parseInt(hex.substr(i, 2), 16));
  return bytesToMac(bytes);
}

async function secureGet() {
  try { return await SecureStore.getItemAsync(KEY); } catch (e) { return null; }
}
async function persist(mac) {
  // Write to BOTH: Keychain is what survives an iOS reinstall; AsyncStorage
  // is the fast/always-available fallback and covers platforms/environments
  // where SecureStore might be unavailable.
  try { await SecureStore.setItemAsync(KEY, mac); } catch (e) { /* keychain unavailable — AsyncStorage still holds it */ }
  try { await AsyncStorage.setItem(KEY, mac); } catch (e) {}
}

export async function getDeviceMac() {
  // 1) Stored value first. On iOS this is the reinstall-proof Keychain value —
  //    reading it BEFORE deriving from IDFV is the whole fix: a returning
  //    device gets its original MAC, not one derived from a freshly-reset IDFV.
  const stored = await secureGet();
  if (stored) return stored;

  // 2) Migrate a legacy AsyncStorage-only value (from before Keychain was
  //    used) into the Keychain so existing users keep their identity across
  //    this update AND any future reinstall — no activation break.
  try {
    const legacy = await AsyncStorage.getItem(KEY);
    if (legacy) { await persist(legacy); return legacy; }
  } catch (e) { /* fall through */ }

  // 3) First run on this device: derive from the OS identifier. Stable across
  //    reinstall on Android (ANDROID_ID); on iOS this is only ever reached on
  //    a genuine first install, since step 1 catches returning devices.
  try {
    let seed = null;
    if (Platform.OS === 'android') seed = Application.getAndroidId();
    else if (Platform.OS === 'ios') seed = await Application.getIosIdForVendorAsync();
    if (seed) {
      const mac = await derivePseudoMac(seed);
      await persist(mac);
      return mac;
    }
  } catch (e) {
    // Platform identifier unavailable — fall through to random.
  }

  // 4) Last resort: a random MAC, persisted so it stays put from here on.
  const bytes = await Crypto.getRandomBytesAsync(6);
  const mac = bytesToMac(Array.from(bytes));
  await persist(mac);
  return mac;
}
