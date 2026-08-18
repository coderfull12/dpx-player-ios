import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Platform, Share } from 'react-native';
import { COLORS, APP_VERSION } from '../config';
import { IS_TV } from '../tv';
import TVFocusable from './TVFocusable';
import { getEntries, subscribe, clearLog, formatLog, logEvent } from '../utils/diagLog';

/**
 * Full-screen diagnostic log viewer — reachable from Settings > About >
 * Diagnostics on every build (not a debug-only feature), so a real user who
 * hits an intermittent bug (the mini->fullscreen "blue screen" race chief
 * among them) can open this, screenshot it, and send the picture back
 * instead of us trying to guess from a machine that never reproduces it.
 *
 * Also used as the crash/error display (see ErrorBoundary + App.js's global
 * handler) — `fatalError` renders a prominent banner above the log when set,
 * so a genuine JS crash shows a readable screen instead of a blank one.
 */
export default function DiagLogViewer({ visible, onClose, fatalError }) {
  const [entries, setEntries] = useState(getEntries());

  useEffect(() => {
    if (!visible) return;
    return subscribe(setEntries);
  }, [visible]);

  if (!visible) return null;

  const deviceLine = `${Platform.OS} ${Platform.Version ?? ''} | app ${APP_VERSION}`.trim();

  async function shareLog() {
    const text = `DPX PLAYER diagnostic log\n${deviceLine}\n\n${formatLog()}`;
    try { await Share.share({ message: text }); } catch (e) {}
  }

  function flagNow() {
    logEvent('user', 'User tapped "Flag this moment" — issue just happened');
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        <Text style={styles.title}>{fatalError ? '⚠ App Error' : 'Diagnostics'}</Text>
        <Text style={styles.deviceLine}>{deviceLine}</Text>
      </View>

      {fatalError ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorMsg} selectable>{String(fatalError.message || fatalError)}</Text>
          {fatalError.stack ? (
            <Text style={styles.errorStack} selectable numberOfLines={12}>{String(fatalError.stack)}</Text>
          ) : null}
        </View>
      ) : null}

      <Text style={styles.sectionLabel}>Recent activity (newest last) — screenshot this if something just went wrong:</Text>
      <ScrollView style={styles.logBox} contentContainerStyle={{ padding: 10 }}>
        {entries.length === 0 ? (
          <Text style={styles.logEmpty}>No events logged yet.</Text>
        ) : entries.map((e, i) => (
          <Text key={i} style={styles.logLine} selectable>
            {new Date(e.t).toLocaleTimeString()} {e.fromPrevSession ? '[prev] ' : ''}[{e.tag}] {e.msg}
            {e.extra !== undefined ? ' ' + safeStringify(e.extra) : ''}
          </Text>
        ))}
      </ScrollView>

      <View style={styles.btnRow}>
        <TVFocusable style={[styles.btn, styles.btnGold]} onPress={flagNow} hasTVPreferredFocus={!fatalError}>
          <Text style={styles.btnGoldText}>Flag this moment</Text>
        </TVFocusable>
        {!IS_TV && (
          <TVFocusable style={styles.btn} onPress={shareLog}>
            <Text style={styles.btnText}>Share log</Text>
          </TVFocusable>
        )}
        <TVFocusable style={styles.btn} onPress={clearLog}>
          <Text style={styles.btnText}>Clear</Text>
        </TVFocusable>
        <TVFocusable style={[styles.btn, styles.btnClose]} onPress={onClose} hasTVPreferredFocus={!!fatalError}>
          <Text style={styles.btnText}>{fatalError ? 'Restart' : 'Close'}</Text>
        </TVFocusable>
      </View>
    </View>
  );
}

function safeStringify(v) {
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

const styles = StyleSheet.create({
  wrap: { ...StyleSheet.absoluteFillObject, backgroundColor: '#0A0D14', zIndex: 9999, elevation: 9999, paddingTop: IS_TV ? 40 : 56, paddingHorizontal: IS_TV ? 40 : 18, paddingBottom: 20 },
  header: { marginBottom: 12 },
  title: { color: COLORS.gold, fontSize: IS_TV ? 26 : 20, fontWeight: '800' },
  deviceLine: { color: 'rgba(255,255,255,.5)', fontSize: 12, marginTop: 4 },
  errorBox: { backgroundColor: 'rgba(255,70,70,.12)', borderWidth: 1, borderColor: 'rgba(255,70,70,.4)', borderRadius: 10, padding: 12, marginBottom: 12 },
  errorMsg: { color: '#ff6b6b', fontWeight: '700', fontSize: 14, marginBottom: 6 },
  errorStack: { color: 'rgba(255,255,255,.6)', fontSize: 11, fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier' },
  sectionLabel: { color: 'rgba(255,255,255,.6)', fontSize: 12, marginBottom: 6 },
  logBox: { flex: 1, backgroundColor: 'rgba(255,255,255,.04)', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,.08)' },
  logEmpty: { color: 'rgba(255,255,255,.4)', fontSize: 13 },
  logLine: { color: 'rgba(255,255,255,.85)', fontSize: 11.5, fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier', marginBottom: 4 },
  btnRow: { flexDirection: 'row', gap: 10, marginTop: 14, flexWrap: 'wrap' },
  btn: { paddingVertical: 10, paddingHorizontal: 16, borderRadius: 10, backgroundColor: 'rgba(255,255,255,.08)', borderWidth: 2, borderColor: 'transparent' },
  btnText: { color: COLORS.text, fontWeight: '700' },
  btnGold: { backgroundColor: COLORS.gold },
  btnGoldText: { color: '#201500', fontWeight: '800' },
  btnClose: { backgroundColor: 'rgba(255,255,255,.14)' },
});
