import React from 'react';
import { View, Text, StyleSheet } from 'react-native';

/**
 * The ONE loading screen shown from app launch until the Hub appears —
 * ported straight from the Windows app's #screen-loading (see
 * workspace/DPXPLAYER/index.html + css/main.css's .splash-* rules) so both
 * apps show the exact same thing instead of two different-looking loaders.
 * Used both while the device/trial check runs (App.js) and while the last
 * playlist auto-opens (PlaylistsScreen.js) so there's no visible seam
 * between them — same screen the whole way through to Hub.
 */
export default function BootSplash({ status = 'CONNECTING TO DPX…' }) {
  return (
    <View style={styles.root}>
      <View style={styles.content}>
        <View style={styles.brand}>
          <Text style={styles.dpx}>DPX</Text>
          <Text style={styles.word}>PLAYER</Text>
        </View>
        <Text style={styles.tag}>PREMIUM STREAMING</Text>
        <View style={styles.divider} />
        <Text style={styles.status}>{status}</Text>
      </View>
      <Text style={styles.foot}>DPX PLAYER</Text>
    </View>
  );
}

const GOLD = '#FFB800';

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000', alignItems: 'center', justifyContent: 'center' },
  content: { alignItems: 'center' },
  brand: { flexDirection: 'row', alignItems: 'flex-end' },
  dpx: { fontSize: 46, fontWeight: '900', letterSpacing: 3, color: GOLD },
  word: { fontSize: 24, fontWeight: '200', letterSpacing: 8, color: 'rgba(255,255,255,0.88)', marginLeft: 10 },
  tag: { fontSize: 12, letterSpacing: 6, color: 'rgba(255,184,0,0.55)', marginTop: 12, fontWeight: '500' },
  divider: { width: 170, height: 1, backgroundColor: GOLD, opacity: 0.6, marginTop: 22 },
  status: { fontSize: 13, letterSpacing: 1.5, color: 'rgba(255,255,255,0.4)', marginTop: 16, textTransform: 'uppercase', textAlign: 'center' },
  foot: { position: 'absolute', bottom: 32, fontSize: 11, letterSpacing: 4, color: 'rgba(255,255,255,0.18)' },
});
