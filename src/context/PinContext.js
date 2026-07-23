import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Animated, ScrollView, useWindowDimensions, BackHandler } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { COLORS } from '../config';
import { IS_TV } from '../tv';
import { useI18n } from '../i18n';
import TVFocusable from '../components/TVFocusable';

const PinContext = createContext(null);

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'cancel'];

export function PinProvider({ children }) {
  const { t } = useI18n();
  const { width: winW, height: winH } = useWindowDimensions();
  const [visible, setVisible] = useState(false);
  const [title, setTitle] = useState('');
  const [sub, setSub] = useState('');
  const [notice, setNotice] = useState('');
  const [buffer, setBuffer] = useState('');
  const [error, setError] = useState('');
  const resolveRef = useRef(null);
  const validateRef = useRef(null);
  const shake = useRef(new Animated.Value(0)).current;

  // ── Sizing ──
  // The app is LANDSCAPE-locked, so a phone's height is the short dimension
  // (~330–400dp). A vertical stack (header above a 4-row keypad) simply does
  // not fit in that height at a usable key size — every attempt to shrink it
  // into fitting either clipped or looked cramped. So on PHONE the layout is
  // now SIDE-BY-SIDE: header column on the left, keypad on the right; only
  // the keypad's 4 rows have to fit the height, which they always can.
  // TV (1080dp tall) keeps the roomy vertical layout that already works.
  const cardPad = IS_TV ? 26 : 16;
  const keyGap = 8;
  let keySize, padW, cardW;
  if (IS_TV) {
    const noticeH = notice ? 44 : 0;
    const headerReserve = 258 + noticeH;
    const availH = winH * 0.94;
    const availW = Math.min(440, winW * 0.42);
    const keyByW = (availW - cardPad * 2 - keyGap * 2) / 3;
    const keyByH = (availH - headerReserve) / 4;
    keySize = Math.max(34, Math.min(keyByW, keyByH, 92));
    padW = keySize * 3 + keyGap * 2;
    cardW = padW + cardPad * 2;
  } else {
    // Keypad height (4 keys + 3 gaps + card padding) fits within 92% of the
    // screen height by construction; keys clamped to a comfortable touch size.
    keySize = Math.max(38, Math.min((winH * 0.92 - cardPad * 2 - keyGap * 3) / 4, 58));
    padW = keySize * 3 + keyGap * 2;
    const headerW = Math.min(210, winW * 0.3);
    cardW = Math.min(headerW + 18 + padW + cardPad * 2, winW * 0.92);
  }

  // `notice` (e.g. "default PIN is 0000") used to be a separate Alert.alert —
  // a native grey system dialog stacked on top of this styled card. Folded
  // into the modal itself so there's only one visual style on screen.
  function askPin({ title: t, sub: s, notice: n, validate }) {
    return new Promise((resolve) => {
      resolveRef.current = resolve;
      validateRef.current = validate || null;
      setTitle(t); setSub(s); setNotice(n || ''); setBuffer(''); setError('');
      setVisible(true);
    });
  }

  function close(result) {
    setVisible(false);
    const r = resolveRef.current; resolveRef.current = null;
    if (r) r(result);
  }

  // Cancels the PIN prompt on hardware back — this used to be RN <Modal>'s
  // own back-button interception via onRequestClose, lost when the overlay
  // moved to a plain View (see the JSX below). Without this, back would fall
  // through to whatever screen sits underneath while the PIN card stayed
  // visible on top, and the caller's `await askPin(...)` would hang forever
  // since nothing ever resolved the promise.
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { close(null); return true; });
    return () => sub.remove();
  }, [visible]);

  function runShake() {
    shake.setValue(0);
    Animated.sequence([
      Animated.timing(shake, { toValue: 10, duration: 50, useNativeDriver: true }),
      Animated.timing(shake, { toValue: -10, duration: 50, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 8, duration: 50, useNativeDriver: true }),
      Animated.timing(shake, { toValue: -8, duration: 50, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 0, duration: 50, useNativeDriver: true }),
    ]).start();
  }

  function press(k) {
    if (k === 'cancel') { close(null); return; }
    if (k === 'clear') { setBuffer((b) => b.slice(0, -1)); setError(''); return; }
    setBuffer((b) => {
      if (b.length >= 4) return b;
      const next = b + k;
      if (next.length === 4) {
        if (validateRef.current && !validateRef.current(next)) {
          setError('incorrect');
          runShake();
          setTimeout(() => setBuffer(''), 450);
        } else {
          setTimeout(() => close(next), 80);
        }
      }
      return next;
    });
  }

  const header = (
    <>
      <View style={styles.iconRing}>
        <Ionicons name="lock-closed-outline" size={IS_TV ? 28 : 20} color={COLORS.gold} />
      </View>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.sub}>{sub}</Text>
      <View style={styles.dots}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={[styles.dot, i < buffer.length && styles.dotFilled]} />
        ))}
      </View>
      <Text style={styles.error}>{error ? t('pinIncorrect') : ' '}</Text>
      {notice ? (
        <View style={styles.noticeBanner}>
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}
    </>
  );

  const keypad = (
    <View style={[styles.pad, { width: padW }]}>
      {KEYS.map((k, i) => (
        <TVFocusable
          key={k}
          style={[styles.key, { width: keySize, height: keySize, marginBottom: i < 9 ? keyGap : 0 }, (k === 'clear' || k === 'cancel') && styles.keyMuted]}
          onPress={() => press(k)}
          hasTVPreferredFocus={i === 0}
        >
          <Text style={[styles.keyText, { fontSize: keySize * 0.32 }, (k === 'clear' || k === 'cancel') && styles.keyTextMuted]}>{k === 'clear' ? '⌫' : k === 'cancel' ? '✕' : k}</Text>
        </TVFocusable>
      ))}
    </View>
  );

  // Plain absolute View, not RN's <Modal> — this app is landscape-locked,
  // and Modal presents a real second UIViewController, which crashes with
  // EXC_CRASH/SIGABRT on iOS during orientation negotiation. This overlay
  // pattern is what the rest of the app already uses (see PlayerScreen's
  // track/style panels). This is the most-triggered of the six modal crash
  // sites (parental/adult-content unlock, reachable from Live/Movies/Series
  // alike), so it's rendered conditionally rather than kept mounted-but-
  // invisible the way Modal's own `visible` prop did it.
  return (
    <PinContext.Provider value={{ askPin }}>
      {children}
      {visible ? (
        <ScrollView style={[styles.backdrop, { position: 'absolute', top: 0, left: 0, width: winW, height: winH }]} contentContainerStyle={styles.backdropContent} showsVerticalScrollIndicator={false}>
          <Animated.View style={[styles.card, { width: cardW, padding: cardPad, transform: [{ translateX: shake }] }]}>
            <LinearGradient
              colors={['#1a2436', '#0d1420']}
              start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            <LinearGradient colors={[COLORS.gold, 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.topEdge} />
            {IS_TV ? (
              <View style={styles.colLayout}>
                {header}
                <View style={{ height: 6 }} />
                {keypad}
              </View>
            ) : (
              <View style={styles.rowLayout}>
                <View style={styles.headerCol}>{header}</View>
                {keypad}
              </View>
            )}
          </Animated.View>
        </ScrollView>
      ) : null}
    </PinContext.Provider>
  );
}

export function usePin() {
  const ctx = useContext(PinContext);
  if (!ctx) throw new Error('usePin must be used within PinProvider');
  return ctx;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,.78)' },
  backdropContent: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  // padding is applied inline (cardPad) so it agrees exactly with the cardW math.
  card: {
    maxWidth: '100%', borderRadius: 22, borderWidth: 1.5, borderColor: 'rgba(255,192,31,.28)',
    overflow: 'hidden',
  },
  topEdge: { position: 'absolute', top: 0, left: 0, right: 0, height: 3 },

  // TV: the classic vertical stack. Phone: header column beside the keypad —
  // the keypad is the only thing whose height matters, so it always fits.
  colLayout: { alignItems: 'center' },
  rowLayout: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  headerCol: { flex: 1, alignItems: 'center', minWidth: 0 },

  iconRing: {
    width: IS_TV ? 60 : 42, height: IS_TV ? 60 : 42, borderRadius: IS_TV ? 30 : 21, marginBottom: 4,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,192,31,0.1)', borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.35)',
  },
  title: { color: COLORS.text, fontSize: IS_TV ? 21 : 17, fontWeight: '800', marginTop: 6, textAlign: 'center' },
  sub: { color: COLORS.muted, fontSize: IS_TV ? 14 : 12, marginTop: 4, textAlign: 'center' },
  dots: { flexDirection: 'row', gap: 12, marginTop: 12, marginBottom: 4 },
  dot: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, borderColor: COLORS.border },
  dotFilled: { backgroundColor: COLORS.gold, borderColor: COLORS.gold },
  error: { color: COLORS.red, fontSize: 12, fontWeight: '700', minHeight: 14 },

  pad: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  key: {
    borderRadius: 14, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)',
  },
  keyMuted: { backgroundColor: 'rgba(255,255,255,0.02)', borderColor: 'rgba(255,255,255,0.06)' },
  keyText: { color: COLORS.text, fontWeight: '700' },
  keyTextMuted: { color: COLORS.muted },

  noticeBanner: {
    marginTop: 6, alignSelf: 'stretch', borderRadius: 10, paddingVertical: 6, paddingHorizontal: 10,
    backgroundColor: 'rgba(255,192,31,0.08)', borderWidth: 1, borderColor: 'rgba(255,192,31,0.25)',
  },
  noticeText: { color: COLORS.gold, fontSize: 11.5, fontWeight: '700', textAlign: 'center' },
});
