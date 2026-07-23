import React, { useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Linking, ScrollView, Animated } from 'react-native';
import TVFocusable from './TVFocusable';
import QRCode from 'react-native-qrcode-svg';
import * as Clipboard from 'expo-clipboard';
import { COLORS, PORTAL_URL } from '../config';
import { IS_TV } from '../tv';
import { useI18n } from '../i18n';
import { useDevice } from '../context/DeviceContext';

/**
 * Right-side "device info" panel — QR + activation status + MAC + device key
 * (each with a Copy button, like the Windows app's .cc-row) + portal link.
 * Content is vertically centered in the panel (Windows' .pl-right/.hub-right
 * are flex column + justify-content:center) — a ScrollView only kicks in if
 * the panel is too short to fit everything.
 */
export default function DeviceInfoPanel() {
  const { t } = useI18n();
  const { mac, deviceKey, status, portalLoginUrl } = useDevice();
  const glow = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    // shadowRadius can't use the native driver, so this loop runs ON THE JS
    // THREAD at 60fps for as long as the panel is mounted — a constant CPU tax
    // a TV box can't afford (it competes with list rendering and D-pad focus
    // handling). TV gets a static glow; phones keep the pulse.
    if (IS_TV) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(glow, { toValue: 1, duration: 1600, useNativeDriver: false }),
        Animated.timing(glow, { toValue: 0, duration: 1600, useNativeDriver: false }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [glow]);

  const statusInfo = ({
    active:    { text: t('deviceActivated'), color: COLORS.green },
    trial:     { text: t('trialActive'), color: COLORS.gold },
    expired:   { text: t('expired'), color: COLORS.red },
    suspended: { text: t('suspended'), color: COLORS.red },
  })[status] || { text: '—', color: COLORS.muted };

  const portalDisplay = `${PORTAL_URL}/portal`; // full URL incl. https://

  const copy = async (val) => { if (val) await Clipboard.setStringAsync(String(val)); };

  const shadowRadius = glow.interpolate({ inputRange: [0, 1], outputRange: [8, 20] });
  const shadowOpacity = glow.interpolate({ inputRange: [0, 1], outputRange: [0.25, 0.55] });

  return (
    <View style={styles.right}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Animated.View style={[styles.qrBox, { shadowRadius, shadowOpacity, shadowColor: COLORS.gold }]}>
          {portalLoginUrl ? <QRCode value={portalLoginUrl} size={82} backgroundColor="#ffffff" color="#0a1626" /> : null}
        </Animated.View>
        <Text style={styles.qrHint}>{t('scanToManage')}</Text>

        <View style={styles.divider} />

        <Text style={[styles.statusLabel, { color: statusInfo.color }]}>{statusInfo.text}</Text>

        {/* MAC row with Copy */}
        <View style={styles.ccRow}>
          <View style={styles.ccVal}>
            <Text style={styles.infoLabel}>{t('macAddress')}</Text>
            <Text style={styles.infoValue} numberOfLines={1} adjustsFontSizeToFit selectable>{mac || '—'}</Text>
          </View>
          <TVFocusable style={styles.copyBtn} onPress={() => copy(mac)}>
            <Text style={styles.copyText}>{t('copy')}</Text>
          </TVFocusable>
        </View>

        {/* Device Key row with Copy */}
        {deviceKey ? (
          <View style={styles.ccRow}>
            <View style={styles.ccVal}>
              <Text style={styles.infoLabel}>{t('deviceKey')}</Text>
              <Text style={styles.infoValue} numberOfLines={1} adjustsFontSizeToFit selectable>{deviceKey}</Text>
            </View>
            <TVFocusable style={styles.copyBtn} onPress={() => copy(deviceKey)}>
              <Text style={styles.copyText}>{t('copy')}</Text>
            </TVFocusable>
          </View>
        ) : null}

        <Text style={styles.portalLabel}>{t('managePlaylists')}</Text>
        <TVFocusable style={styles.portalBox} onPress={() => Linking.openURL(portalLoginUrl)}>
          <Text style={styles.portalText} numberOfLines={1} adjustsFontSizeToFit>{portalDisplay}</Text>
        </TVFocusable>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  right: {
    width: 230, backgroundColor: 'rgba(0,0,0,0.30)',
    borderLeftWidth: 1, borderLeftColor: 'rgba(255,192,31,0.12)',
  },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 16, paddingHorizontal: 14 },
  qrBox: { backgroundColor: '#fff', padding: 6, borderRadius: 9, elevation: 6 },
  qrHint: { color: COLORS.muted, fontSize: 9.5, marginTop: 8, letterSpacing: 0.3, textAlign: 'center' },
  divider: { height: 1, alignSelf: 'stretch', backgroundColor: 'rgba(255,192,31,0.18)', marginVertical: 14 },
  statusLabel: { fontSize: 12, fontWeight: '800', textAlign: 'center', marginBottom: 12 },

  ccRow: {
    alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    backgroundColor: 'rgba(0,0,0,0.28)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.09)', borderRadius: 9,
    paddingVertical: 7, paddingHorizontal: 9, marginBottom: 9,
  },
  ccVal: { flex: 1, minWidth: 0 },
  infoLabel: { color: COLORS.muted, fontSize: 8.5, letterSpacing: 0.8, textTransform: 'uppercase' },
  infoValue: { color: COLORS.gold, fontSize: 11.5, fontFamily: 'monospace', fontWeight: '700', marginTop: 2 },
  copyBtn: { backgroundColor: 'rgba(255,255,255,0.10)', borderRadius: 7, paddingVertical: 5, paddingHorizontal: 10 },
  copyText: { color: COLORS.text, fontSize: 11, fontWeight: '700' },

  portalLabel: { color: COLORS.muted, fontSize: 9, letterSpacing: 1.2, textTransform: 'uppercase', marginTop: 6, marginBottom: 6 },
  portalBox: { alignSelf: 'stretch', backgroundColor: 'rgba(255,192,31,.08)', borderWidth: 1, borderColor: 'rgba(255,192,31,.3)', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 8 },
  portalText: { color: COLORS.gold, fontSize: 10.5, fontWeight: '700', textAlign: 'center' },
});
