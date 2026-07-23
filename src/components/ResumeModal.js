import React from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { COLORS } from '../config';
import { IS_TV } from '../tv';
import TVFocusable from './TVFocusable';

/**
 * Resume-or-start-over prompt for movies and series episodes.
 *
 * This replaces a native Alert.alert() (same Android-TV focus bug class as the
 * parental-PIN notice). When `pos`/`dur` are provided it also shows WHERE you
 * stopped — a progress bar plus the exact timestamp on the Resume button — so
 * the choice isn't blind.
 */

function fmtTime(s) {
  if (!s || !isFinite(s) || s < 0) return '0:00';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

// Plain absolute View, not RN's <Modal> — this app is landscape-locked, and
// Modal presents a real second UIViewController, which crashes with
// EXC_CRASH/SIGABRT on iOS during orientation negotiation. This overlay
// pattern is what the rest of the app already uses (see PlayerScreen's
// track/style panels).
export default function ResumeModal({ visible, t, label, pos, dur, onResume, onStartOver, onCancel }) {
  const { width: winW, height: winH } = useWindowDimensions();
  const frac = pos && dur ? Math.min(1, pos / dur) : null;
  if (!visible) return null;
  return (
      <View style={[styles.backdrop, { position: 'absolute', top: 0, left: 0, width: winW, height: winH }]}>
        <View style={styles.card}>
          <LinearGradient colors={['#1a2436', '#0d1420']} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
          <LinearGradient colors={[COLORS.gold, 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.topEdge} />

          {/* Same icon-ring recipe as the PIN modal / locked screens — the old
              bare ▶ glyph floated unanchored and sat visibly off-center. */}
          <View style={styles.iconRing}>
            <Text style={styles.icon}>▶</Text>
          </View>
          <Text style={styles.title}>{t('resumeTitle')}</Text>
          <Text style={styles.sub}>{t('resumeMsg')}</Text>

          {/* WHAT is being resumed (series: "Season 2 · Episode 5") — without
              this, "Watch Season" resuming a different season than the one on
              screen looked like it picked an episode at random. */}
          {label ? (
            <View style={styles.epChip}>
              <Text style={styles.epChipText}>{label}</Text>
            </View>
          ) : null}

          {/* Where you stopped — bar + timestamps, only when known. */}
          {frac != null ? (
            <View style={styles.progressWrap}>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${Math.round(frac * 100)}%` }]} />
              </View>
              <View style={styles.progressTimes}>
                <Text style={styles.progressAt}>{fmtTime(pos)}</Text>
                <Text style={styles.progressDur}>{fmtTime(dur)}</Text>
              </View>
            </View>
          ) : null}

          <View style={styles.actions}>
            <TVFocusable style={styles.btnPrimary} onPress={onResume} hasTVPreferredFocus>
              <Text style={styles.btnPrimaryText}>▶  {t('resume')}{pos ? `  ·  ${fmtTime(pos)}` : ''}</Text>
            </TVFocusable>
            <View style={styles.ghostRow}>
              <TVFocusable style={styles.btnGhost} onPress={onStartOver}>
                <Text style={styles.btnGhostText}>↺  {t('startOver')}</Text>
              </TVFocusable>
              <TVFocusable style={styles.btnGhost} onPress={onCancel}>
                <Text style={styles.btnGhostText}>{t('cancel')}</Text>
              </TVFocusable>
            </View>
          </View>
        </View>
      </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,.78)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: {
    width: IS_TV ? 400 : 350, maxWidth: '100%', borderRadius: 20, borderWidth: 1.5, borderColor: 'rgba(255,192,31,.28)',
    padding: IS_TV ? 26 : 20, alignItems: 'center', overflow: 'hidden',
  },
  topEdge: { position: 'absolute', top: 0, left: 0, right: 0, height: 3 },

  iconRing: {
    width: IS_TV ? 52 : 44, height: IS_TV ? 52 : 44, borderRadius: IS_TV ? 26 : 22, marginBottom: 8,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,192,31,0.1)', borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.35)',
  },
  // includeFontPadding:false + a hair of left offset: Android pads text glyphs
  // below the baseline and ▶ leans left in its em-box — both nudged the icon
  // visibly off the ring's center before.
  icon: { fontSize: IS_TV ? 20 : 17, color: COLORS.gold, includeFontPadding: false, textAlign: 'center', marginLeft: 3 },

  title: { color: COLORS.text, fontSize: IS_TV ? 19 : 17, fontWeight: '800', textAlign: 'center' },
  sub: { color: COLORS.muted, fontSize: IS_TV ? 13.5 : 12.5, marginTop: 6, textAlign: 'center' },

  epChip: {
    marginTop: 12, borderRadius: 999, paddingVertical: 5, paddingHorizontal: 14,
    backgroundColor: 'rgba(255,192,31,0.1)', borderWidth: 1, borderColor: 'rgba(255,192,31,0.35)',
  },
  epChipText: { color: COLORS.gold, fontSize: IS_TV ? 13.5 : 12.5, fontWeight: '800' },

  progressWrap: { alignSelf: 'stretch', marginTop: 14 },
  progressTrack: { height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.14)', overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: COLORS.gold },
  progressTimes: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 5 },
  progressAt: { color: COLORS.gold, fontSize: 11.5, fontWeight: '800', fontVariant: ['tabular-nums'] },
  progressDur: { color: COLORS.muted, fontSize: 11.5, fontWeight: '600', fontVariant: ['tabular-nums'] },

  actions: { marginTop: 16, alignSelf: 'stretch', gap: 9 },
  btnPrimary: { backgroundColor: COLORS.gold, borderRadius: 12, paddingVertical: IS_TV ? 13 : 11, alignItems: 'center' },
  btnPrimaryText: { color: '#201500', fontWeight: '900', fontSize: IS_TV ? 15 : 14, fontVariant: ['tabular-nums'] },
  // Start Over + Cancel share one row — the old three stacked full-width
  // buttons made the card taller than a landscape phone screen.
  ghostRow: { flexDirection: 'row', gap: 9 },
  btnGhost: { flex: 1, backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', borderRadius: 12, paddingVertical: IS_TV ? 12 : 10, alignItems: 'center' },
  btnGhostText: { color: COLORS.text2, fontWeight: '700', fontSize: IS_TV ? 13.5 : 12.5 },
});
