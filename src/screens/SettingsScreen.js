import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageAccessFramework } from 'expo-file-system/legacy';
import { setRecordingFolderUri, isRecordingSupported } from 'expo-video';
import { COLORS, APP_VERSION } from '../config';
import { IS_TV } from '../tv';
import { useI18n, LANGS } from '../i18n';
import { useDevice } from '../context/DeviceContext';
import { useBrowse } from '../context/BrowseContext';
import { usePin } from '../context/PinContext';
import { RECORDING_FOLDER_KEY } from '../context/PlaybackContext';
import LivingBackground from '../components/LivingBackground';
import TVFocusable from '../components/TVFocusable';
import * as Xtream from '../xtream';
import * as Store from '../store';
import { getParentalPin, setParentalPin } from '../parental';

// Built per-render inside the component so "Default" is translated; HLS/TS
// are technical names, identical in every language.
function formatOpts(t) {
  return [
    { label: t('formatDefault'), value: 'default' },
    { label: 'HLS', value: 'm3u8' },
    { label: 'TS', value: 'ts' },
  ];
}

// Ionicons names, not raw emoji — this screen was the one spot the app's
// earlier icon-modernization sweep missed. Raw emoji glyphs render fine on
// Android but showed as "?" tofu boxes on iOS in some Text styling contexts
// here; Ionicons is a bundled vector font, so it renders identically and
// reliably on both, matching every other icon in the app.
const SECTIONS = [
  { key: 'general', icon: 'settings-outline', label: 'general' },
  { key: 'security', icon: 'lock-closed-outline', label: 'parentalPin' },
  { key: 'about', icon: 'information-circle-outline', label: 'about' },
];

function Toggle({ options, value, onChange }) {
  return (
    <View style={styles.opts}>
      {options.map((opt) => {
        const label = typeof opt === 'string' ? opt : opt.label;
        const val = typeof opt === 'string' ? opt : opt.value;
        const active = val === value;
        return (
          <TVFocusable key={val} style={[styles.opt, active && styles.optActive]} onPress={() => onChange(val)}>
            <Text style={[styles.optText, active && styles.optTextActive]}>{label}</Text>
          </TVFocusable>
        );
      })}
    </View>
  );
}

/** Card row: icon square + label/description + a control on the right. */
function Row({ icon, label, desc, children }) {
  return (
    <View style={styles.rowCard}>
      <View style={styles.rowHead}>
        <View style={styles.rowIcon}><Ionicons name={icon} size={15} color={COLORS.gold} /></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.rowLabel}>{label}</Text>
          {desc ? <Text style={styles.rowDesc}>{desc}</Text> : null}
        </View>
        {children && !React.isValidElement(children) ? null : null}
      </View>
      {children ? <View style={styles.rowControl}>{children}</View> : null}
    </View>
  );
}

/** Card row with the control inline on the right (for buttons). */
function ActionRow({ icon, label, desc, btnText, onPress }) {
  return (
    <View style={styles.rowCard}>
      <View style={styles.rowHead}>
        <View style={styles.rowIcon}><Ionicons name={icon} size={15} color={COLORS.gold} /></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.rowLabel}>{label}</Text>
          {desc ? <Text style={styles.rowDesc}>{desc}</Text> : null}
        </View>
        <TVFocusable style={styles.execBtn} onPress={onPress}>
          <Text style={styles.execText}>{btnText}</Text>
        </TVFocusable>
      </View>
    </View>
  );
}

function AboutRow({ label, value, mono }) {
  return (
    <View style={styles.aboutRow}>
      <Text style={styles.aboutLabel}>{label}</Text>
      <Text style={[styles.aboutValue, mono && styles.mono]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
    </View>
  );
}

export default function SettingsScreen({ navigation }) {
  const { t, lang, setLang } = useI18n();
  const { mac, deviceKey, status, portal } = useDevice();
  const { refreshPlaylist } = useBrowse();
  const { askPin } = usePin();
  const [section, setSection] = useState('general');
  const [format, setFormat] = useState('default');
  const [cleared, setCleared] = useState({});
  // In-app feedback banner for the PIN flow — replaces two Alert.alert()
  // calls, the native grey dialog that D-pad focus can't reliably reach on
  // Android TV (the same bug class fixed everywhere else in the app).
  const [pinMsg, setPinMsg] = useState(null); // { text, ok }
  const pinMsgTimer = useRef(null);

  function showPinMsg(text, ok) {
    setPinMsg({ text, ok });
    clearTimeout(pinMsgTimer.current);
    pinMsgTimer.current = setTimeout(() => setPinMsg(null), 3500);
  }

  useEffect(() => {
    AsyncStorage.getItem('dpx_format').then((v) => { if (v) { setFormat(v); Xtream.setStreamFormat(v); } });
  }, []);

  async function changeFormat(v) {
    setFormat(v);
    Xtream.setStreamFormat(v);
    await AsyncStorage.setItem('dpx_format', v);
  }

  // Recording folder — Android only. Uses the Storage Access Framework's
  // system folder picker via expo-file-system (already a dependency): the
  // user explicitly grants access to ONE folder they chose themselves, no
  // storage permission of any kind involved. PlaybackContext.js restores
  // this same AsyncStorage value into the native side once per app boot.
  const [recordingFolderUri, setRecordingFolderUriState] = useState(null);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    AsyncStorage.getItem(RECORDING_FOLDER_KEY).then(setRecordingFolderUriState);
  }, []);

  function folderLabel(uri) {
    if (!uri) return t('recordingFolderDefault');
    try {
      const decoded = decodeURIComponent(uri);
      const last = decoded.split('/').filter(Boolean).pop();
      return last || decoded;
    } catch (e) {
      return uri;
    }
  }

  async function chooseRecordingFolder() {
    const res = await StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!res.granted) return;
    await AsyncStorage.setItem(RECORDING_FOLDER_KEY, res.directoryUri);
    setRecordingFolderUriState(res.directoryUri);
    try { setRecordingFolderUri(res.directoryUri); } catch (e) {}
  }

  async function resetRecordingFolder() {
    await AsyncStorage.removeItem(RECORDING_FOLDER_KEY);
    setRecordingFolderUriState(null);
    try { setRecordingFolderUri(null); } catch (e) {}
  }

  async function clearWatchLists() {
    await Store.clearRecent();
    setCleared((c) => ({ ...c, watch: true }));
  }
  async function clearCache() {
    // Actually clear something: drop every cached category/stream list and
    // re-fetch the category index from the panel. (Previously this button
    // only flipped its own label to ✓ and cleared nothing at all.)
    try { await refreshPlaylist(); } catch (e) { /* offline — caches are still dropped */ }
    setCleared((c) => ({ ...c, cache: true }));
  }

  async function changePin() {
    const pin = await getParentalPin();
    const cur = await askPin({ title: t('pinTitleCurrent'), sub: t('pinSubCurrent'), validate: (p) => p === pin });
    if (!cur) return;
    const n1 = await askPin({ title: t('pinTitleNew'), sub: t('pinSubNew') });
    if (!n1) return;
    const n2 = await askPin({ title: t('pinTitleConfirm'), sub: t('pinSubConfirm') });
    if (!n2) return;
    if (n1 !== n2) { showPinMsg(t('pinMismatch'), false); return; }
    await setParentalPin(n1);
    showPinMsg(t('pinChanged'), true);
  }

  const statusText = status === 'active' ? t('activeShort') : status === 'trial' ? t('trialShort') : status;

  return (
    <View style={styles.wrap}>
      <LivingBackground dim />

      {/* ── TOP BAR — same chrome as Browse (brand · Home · section pills),
          minus the search box: there's nothing to search in Settings. The old
          bare "← Back / Settings" header was the last screen not wearing the
          app's standard top bar. ── */}
      <View style={styles.topBar}>
        <View style={styles.brandRow}>
          <Text style={styles.brandDpx}>DPX</Text>
          <Text style={styles.brandPlayer}> PLAYER</Text>
        </View>
        <View style={styles.tabPipe} />
        <View style={styles.tabRow}>
          <TVFocusable style={styles.tabBtn} onPress={() => navigation.navigate('Hub')}>
            <View style={styles.tabBtnRow}>
              <Ionicons name="home-outline" size={12.5} color={COLORS.text2} />
              <Text style={styles.tabBtnText}>{t('home')}</Text>
            </View>
          </TVFocusable>
          {SECTIONS.map((s, i) => (
            <TVFocusable
              key={s.key}
              style={[styles.tabBtn, section === s.key && styles.tabBtnActive]}
              onPress={() => setSection(s.key)}
              hasTVPreferredFocus={i === 0}
            >
              {/* Icon + label as siblings in a row, not baked into one Text
                  string — Ionicons is its own component, not a glyph a Text
                  node can contain. (The old multi-Text-child version had an
                  unrelated Android TV bug where the label sometimes dropped
                  after the pill's active style toggled; a View row sidesteps
                  that the same way the rest of the app's icon+label buttons
                  already do — see PlayerScreen's control row.) */}
              <View style={styles.tabBtnRow}>
                <Ionicons name={s.icon} size={12.5} color={section === s.key ? '#201500' : COLORS.text2} />
                <Text style={[styles.tabBtnText, section === s.key && styles.tabBtnTextActive]}>{t(s.label)}</Text>
              </View>
            </TVFocusable>
          ))}
        </View>
        <View style={styles.pageTagRow}>
          <Ionicons name="settings-outline" size={11} color={COLORS.muted} />
          <Text style={styles.pageTag}>{t('settings')}</Text>
        </View>
      </View>

      <View style={styles.body}>
        {/* ── Content — one centered readable column; the section choice now
            lives in the top bar pills, like Live TV/Movies/Series do. ── */}
        <ScrollView style={styles.content} contentContainerStyle={styles.contentPad} showsVerticalScrollIndicator={false}>
          <View style={styles.column}>
          {section === 'general' ? (
            <>
              <Row icon="globe-outline" label={t('language')}>
                <Toggle options={LANGS} value={lang} onChange={setLang} />
              </Row>
              <Row icon="film-outline" label={t('streamFormat')} desc={t('streamFormatDesc')}>
                <Toggle options={formatOpts(t)} value={format} onChange={changeFormat} />
              </Row>
              <ActionRow icon="time-outline" label={t('clearWatchLists')} desc={t('clearWatchListsDesc')}
                btnText={cleared.watch ? `✓ ${t('done')}` : t('execute')} onPress={clearWatchLists} />
              <ActionRow icon="trash-outline" label={t('clearCache')} desc={t('clearCacheDesc')}
                btnText={cleared.cache ? `✓ ${t('done')}` : t('execute')} onPress={clearCache} />
              {/* Live recording is Android-only — see LivePlayerScreen.js and
                  TeeDataSource.kt patched into expo-video. */}
              {Platform.OS === 'android' ? (
                <ActionRow icon="albums-outline" label={t('myRecordings')} desc={t('myRecordingsDesc')}
                  btnText={t('open')} onPress={() => navigation.navigate('Recordings')} />
              ) : null}
              {Platform.OS === 'android' && isRecordingSupported() ? (
                <Row icon="folder-outline" label={t('recordingFolder')} desc={t('recordingFolderDesc')}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <Text style={[styles.rowDesc, { flexShrink: 1 }]} numberOfLines={1}>{folderLabel(recordingFolderUri)}</Text>
                    <TVFocusable style={styles.execBtn} onPress={chooseRecordingFolder}>
                      <Text style={styles.execText}>{t('chooseFolder')}</Text>
                    </TVFocusable>
                    {recordingFolderUri ? (
                      <TVFocusable style={styles.execBtn} onPress={resetRecordingFolder}>
                        <Text style={styles.execText}>{t('useDefault')}</Text>
                      </TVFocusable>
                    ) : null}
                  </View>
                </Row>
              ) : null}
            </>
          ) : null}

          {section === 'security' ? (
            <>
              <ActionRow icon="lock-closed-outline" label={t('parentalPin')} desc={t('parentalPinDesc')}
                btnText={t('changePin')} onPress={changePin} />
              {pinMsg ? (
                <View style={[styles.pinBanner, pinMsg.ok ? styles.pinBannerOk : styles.pinBannerErr]}>
                  <Text style={[styles.pinBannerText, { color: pinMsg.ok ? COLORS.green : COLORS.red }]}>
                    {pinMsg.ok ? '✓ ' : '✕ '}{pinMsg.text}
                  </Text>
                </View>
              ) : null}
            </>
          ) : null}

          {section === 'about' ? (
            <View style={styles.aboutCard}>
              <View style={styles.aboutBrand}>
                <Text style={styles.aboutDpx}>DPX</Text>
                <Text style={styles.aboutPlayer}>PLAYER</Text>
              </View>
              <AboutRow label={t('version')} value={APP_VERSION} />
              {/* Device diagnostics — deliberately raw, not translated. This
                  reports what Android itself says about the hardware, so a
                  rendering problem on one specific box can be diagnosed from
                  facts instead of assumptions. `uiMode` is
                  UiModeManager.getCurrentModeType() (Android's authoritative
                  TV check, and exactly what Platform.isTV reads); a box that
                  reports "normal" here is telling every app on it that it is
                  NOT a television, regardless of how it looks. */}
              <AboutRow
                label="Device"
                value={`${Platform.constants?.Manufacturer || '?'} ${Platform.constants?.Model || '?'}`}
                mono
              />
              <AboutRow
                label="Android / uiMode"
                value={`API ${Platform.Version} · ${Platform.constants?.uiMode || '?'} · isTV=${String(Platform.isTV === true)} · IS_TV=${String(IS_TV)}`}
                mono
              />
              <AboutRow label={t('macAddress')} value={mac || '—'} mono />
              <AboutRow label={t('deviceKey')} value={deviceKey || '—'} mono />
              <AboutRow label={t('status')} value={statusText || '—'} />
              <AboutRow label={t('portalUrl')} value={`${portal}/portal`} mono />
            </View>
          ) : null}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#060a12' },

  // Same top-bar recipe as BrowseScreen so every main screen shares one
  // chrome: brand · pipe · Home + section pills. Search omitted on purpose.
  topBar: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: IS_TV ? 10 : 7,
    borderBottomWidth: 1, borderBottomColor: 'rgba(255,192,31,0.16)', backgroundColor: 'rgba(6,10,18,0.85)',
  },
  brandRow: { flexDirection: 'row', alignItems: 'baseline' },
  brandDpx: { color: COLORS.gold, fontWeight: '900', fontSize: 16, letterSpacing: 1 },
  brandPlayer: { color: COLORS.text, fontWeight: '300', fontSize: 13, letterSpacing: 2 },
  tabPipe: { width: 1, height: 18, backgroundColor: 'rgba(255,255,255,0.12)' },
  tabRow: { flexDirection: 'row', gap: 6, flex: 1 },
  tabBtn: { paddingVertical: 6, paddingHorizontal: 15, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  tabBtnActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  tabBtnRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tabBtnText: { color: COLORS.text2, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4 },
  tabBtnTextActive: { color: '#201500' },
  pageTagRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  pageTag: { color: COLORS.muted, fontSize: 11.5, fontWeight: '700', letterSpacing: 2, textTransform: 'uppercase' },

  body: { flex: 1 },
  content: { flex: 1 },
  contentPad: { padding: IS_TV ? 26 : 16, paddingBottom: 30 },
  // Centered readable column — settings cards shouldn't stretch edge-to-edge
  // across a 1920px TV panel.
  column: { width: '100%', maxWidth: IS_TV ? 900 : 640, alignSelf: 'center' },

  rowCard: {
    backgroundColor: 'rgba(255,255,255,.035)', borderWidth: 1, borderColor: COLORS.border,
    borderRadius: 13, padding: IS_TV ? 18 : 13, marginBottom: IS_TV ? 14 : 10,
  },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: IS_TV ? 14 : 11 },
  rowIcon: {
    width: IS_TV ? 42 : 32, height: IS_TV ? 42 : 32, borderRadius: 9, backgroundColor: 'rgba(255,192,31,.1)',
    borderWidth: 1, borderColor: 'rgba(255,192,31,.25)', alignItems: 'center', justifyContent: 'center',
  },
  rowLabel: { color: COLORS.text, fontWeight: '800', fontSize: IS_TV ? 16.5 : 13.5 },
  rowDesc: { color: COLORS.muted, fontSize: IS_TV ? 13 : 11, marginTop: 2, lineHeight: IS_TV ? 18 : 15 },
  rowControl: { marginTop: IS_TV ? 14 : 11, marginLeft: IS_TV ? 56 : 43 },

  opts: { flexDirection: 'row', flexWrap: 'wrap', gap: IS_TV ? 9 : 7 },
  opt: { backgroundColor: COLORS.bg2, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: IS_TV ? 17 : 13, paddingVertical: IS_TV ? 9 : 6 },
  optActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  optText: { color: COLORS.text2, fontWeight: '700', fontSize: IS_TV ? 14.5 : 12 },
  optTextActive: { color: '#201500' },

  execBtn: {
    backgroundColor: 'rgba(255,192,31,.08)', borderRadius: 999, borderWidth: 1, borderColor: 'rgba(255,192,31,.35)',
    paddingHorizontal: IS_TV ? 19 : 15, paddingVertical: IS_TV ? 10 : 7,
  },
  execText: { color: COLORS.gold, fontWeight: '800', fontSize: IS_TV ? 14.5 : 12 },

  // In-app PIN feedback banner (replaces the native Alert dialogs).
  pinBanner: { borderRadius: 12, borderWidth: 1.5, paddingVertical: IS_TV ? 14 : 11, paddingHorizontal: 16, marginTop: 2 },
  pinBannerOk: { backgroundColor: 'rgba(53,194,107,.1)', borderColor: 'rgba(53,194,107,.35)' },
  pinBannerErr: { backgroundColor: 'rgba(240,82,75,.1)', borderColor: 'rgba(240,82,75,.35)' },
  pinBannerText: { fontWeight: '800', fontSize: IS_TV ? 15 : 13, textAlign: 'center' },

  dnsHintCard: {
    backgroundColor: 'rgba(47,128,224,.06)', borderWidth: 1, borderColor: 'rgba(47,128,224,.25)',
    borderRadius: 13, padding: 14,
  },
  dnsHintTitle: { color: '#6fb3ff', fontWeight: '800', fontSize: 12, marginBottom: 8, letterSpacing: 0.3 },
  dnsHintText: { color: COLORS.text2, fontSize: 11.5, lineHeight: 19 },
  dnsHintFoot: { color: COLORS.muted, fontSize: 10.5, marginTop: 8, lineHeight: 15 },

  aboutCard: {
    backgroundColor: 'rgba(255,255,255,.035)', borderWidth: 1, borderColor: COLORS.border,
    borderRadius: 13, paddingHorizontal: 16, paddingBottom: 6,
  },
  aboutBrand: { flexDirection: 'row', alignItems: 'baseline', gap: 7, paddingTop: 14, paddingBottom: 6 },
  aboutDpx: { color: COLORS.gold, fontWeight: '900', fontSize: IS_TV ? 26 : 20, letterSpacing: 1 },
  aboutPlayer: { color: COLORS.text, fontWeight: '300', fontSize: IS_TV ? 17 : 13, letterSpacing: 4 },
  aboutRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 14, paddingVertical: IS_TV ? 14 : 11, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,.06)' },
  aboutLabel: { color: COLORS.text2, fontWeight: '700', fontSize: IS_TV ? 15 : 12.5 },
  aboutValue: { color: COLORS.text, fontSize: IS_TV ? 15 : 12.5, maxWidth: '58%', textAlign: 'right' },
  mono: { color: COLORS.gold, fontFamily: 'monospace' },
});
