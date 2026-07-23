import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet, Linking, Platform, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as Clipboard from 'expo-clipboard';
import { COLORS } from '../config';
import { IS_TV } from '../tv';
import { useI18n } from '../i18n';
import { useDevice } from '../context/DeviceContext';
import LivingBackground from '../components/LivingBackground';
import TVFocusable from '../components/TVFocusable';

export default function LockedScreen() {
  const { t } = useI18n();
  const { status, mac, deviceKey, portalLoginUrl, refresh } = useDevice();
  const [copied, setCopied] = useState(null); // 'mac' | 'key' | null
  const copiedTimer = useRef(null);

  const title = status === 'suspended' ? t('deviceSuspended') : t('activationRequired');
  const msg = status === 'suspended' ? t('suspendedMsg') : t('activationMsg');

  async function copy(which, val) {
    if (!val) return;
    await Clipboard.setStringAsync(String(val));
    setCopied(which);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(null), 1600);
  }

  // Header block: lock badge + title + message.
  const header = (
    <View style={styles.headerCol}>
      <View style={styles.iconRing}>
        <Ionicons name="lock-closed-outline" size={IS_TV ? 28 : 24} color={COLORS.gold} />
      </View>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.msg}>{msg}</Text>
    </View>
  );

  // Action block: the glass card with MAC / device key (each with a Copy
  // button, same .cc-row recipe as the Playlists page's device panel) plus
  // the two buttons.
  const actions = (
    <View style={styles.actionCol}>
      <View style={styles.card}>
        <LinearGradient colors={['#1a2436', '#0d1420']} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
        <LinearGradient colors={[COLORS.gold, 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.cardAccent} />

        <View style={styles.ccRow}>
          <View style={styles.ccVal}>
            <Text style={styles.label}>{t('macAddress')}</Text>
            <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit selectable>{mac || '—'}</Text>
          </View>
          <TVFocusable style={styles.copyBtn} onPress={() => copy('mac', mac)}>
            <Text style={styles.copyText}>{copied === 'mac' ? '✓' : t('copy')}</Text>
          </TVFocusable>
        </View>

        {deviceKey ? (
          <View style={[styles.ccRow, { marginBottom: 0 }]}>
            <View style={styles.ccVal}>
              <Text style={styles.label}>{t('deviceKey')}</Text>
              <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit selectable>{deviceKey}</Text>
            </View>
            <TVFocusable style={styles.copyBtn} onPress={() => copy('key', deviceKey)}>
              <Text style={styles.copyText}>{copied === 'key' ? '✓' : t('copy')}</Text>
            </TVFocusable>
          </View>
        ) : null}
      </View>

      <TVFocusable style={styles.btnPrimary} onPress={() => Linking.openURL(portalLoginUrl)} hasTVPreferredFocus>
        <Text style={styles.btnPrimaryText}>{t('openPortalActivate')}</Text>
      </TVFocusable>
      <TVFocusable style={styles.btnGhost} onPress={refresh}>
        <Text style={styles.btnGhostText}>{t('activatedRefresh')}</Text>
      </TVFocusable>
    </View>
  );

  return (
    <View style={styles.wrap}>
      <LivingBackground />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {IS_TV ? (
          // TV: a 1080dp-tall screen fits the classic centered column easily.
          <View style={styles.colTV}>
            {header}
            {actions}
          </View>
        ) : (
          // Phone is landscape-locked (~330–400dp tall): stacking everything
          // vertically NEVER fits, which is why the button kept falling off
          // the bottom. Side-by-side, each column is short enough on its own.
          <View style={styles.rowPhone}>
            {header}
            {actions}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  // #060a12 to match LivingBackground's base — every other screen sits on this.
  wrap: { flex: 1, backgroundColor: '#060a12' },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 16, paddingHorizontal: 24 },

  colTV: { width: '100%', maxWidth: 480, alignItems: 'center' },
  rowPhone: { width: '100%', maxWidth: 700, flexDirection: 'row', alignItems: 'center', gap: 26 },

  headerCol: IS_TV
    ? { alignItems: 'center', marginBottom: 18 }
    : { flex: 1, alignItems: 'center', minWidth: 0 },
  actionCol: IS_TV
    ? { alignSelf: 'stretch' }
    : { flex: 1.25, minWidth: 0 },

  iconRing: {
    width: IS_TV ? 56 : 48, height: IS_TV ? 56 : 48, borderRadius: IS_TV ? 28 : 24, marginBottom: 10,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,192,31,0.1)', borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.35)',
  },
  title: { color: COLORS.text, fontSize: IS_TV ? 23 : 19, fontWeight: '800', marginBottom: 6, textAlign: 'center' },
  msg: { color: COLORS.muted, fontSize: IS_TV ? 14 : 12.5, textAlign: 'center', lineHeight: IS_TV ? 19 : 18 },

  // Same glass-card recipe as Playlists/the PIN modal — translucent gradient
  // fill + gold top accent.
  card: {
    alignSelf: 'stretch', borderRadius: 16, borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.2)',
    padding: IS_TV ? 16 : 12, marginBottom: 12, overflow: 'hidden',
    shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 4,
  },
  cardAccent: { position: 'absolute', top: 0, left: 0, right: 0, height: 2 },

  // .cc-row — identical structure to DeviceInfoPanel on the Playlists page:
  // label+value on the left, Copy button on the right.
  ccRow: {
    alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    backgroundColor: 'rgba(0,0,0,0.28)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.09)', borderRadius: 9,
    paddingVertical: 7, paddingHorizontal: 10, marginBottom: 9,
  },
  ccVal: { flex: 1, minWidth: 0 },
  label: { color: COLORS.muted, fontSize: IS_TV ? 10 : 9, letterSpacing: 1, textTransform: 'uppercase' },
  value: {
    color: COLORS.gold, fontSize: IS_TV ? 15 : 13, marginTop: 2, letterSpacing: 1, fontWeight: '700',
    // 'Menlo' exists only on iOS; Android needs 'monospace' for the aligned look.
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  copyBtn: { backgroundColor: 'rgba(255,255,255,0.10)', borderRadius: 7, paddingVertical: 6, paddingHorizontal: 12, minWidth: 52, alignItems: 'center' },
  copyText: { color: COLORS.text, fontSize: 11.5, fontWeight: '700' },

  btnPrimary: {
    alignSelf: 'stretch', backgroundColor: COLORS.gold, paddingVertical: IS_TV ? 14 : 11, paddingHorizontal: 20,
    borderRadius: 12, alignItems: 'center', marginBottom: 6,
  },
  btnPrimaryText: { color: '#201500', fontWeight: '800', fontSize: IS_TV ? 16 : 14 },
  // A real button case (glass fill + border), not bare floating text — it
  // reads as tappable now instead of looking like a stray caption.
  btnGhost: {
    alignSelf: 'stretch', alignItems: 'center', paddingVertical: IS_TV ? 12 : 9, borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.16)',
  },
  btnGhostText: { color: COLORS.text, fontSize: IS_TV ? 15 : 13, fontWeight: '700' },
});
