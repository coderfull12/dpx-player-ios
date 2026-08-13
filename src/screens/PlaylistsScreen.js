import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, FlatList, ScrollView, ActivityIndicator, StyleSheet, Linking, BackHandler, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { LinearGradient } from 'expo-linear-gradient';
import { COLORS } from '../config';
import { useI18n } from '../i18n';
import { useDevice } from '../context/DeviceContext';
import { useBrowse } from '../context/BrowseContext';
import { usePlayback } from '../context/PlaybackContext';
import DeviceInfoPanel from '../components/DeviceInfoPanel';
import LivingBackground from '../components/LivingBackground';
import TVFocusable from '../components/TVFocusable';
import BootSplash from '../components/BootSplash';
import { IS_TV } from '../tv';
import * as api from '../api';
import * as Xtream from '../xtream';
import * as Store from '../store';
import { USER_AGENT } from '../config';

// Silently re-check for new playlists while on this screen — same 8s poll as
// the Windows/Tizen apps. As soon as one appears, jump straight into it.
// Only ticks while this screen is actually on top (see the focus-gated effect
// below). A customer who has just been given a playlist sits here waiting for
// it to appear, so checking often is worth it here — and nowhere else.
const POLL_MS = 10000;

/**
 * Ask the playlist's OWN Xtream server whether the account is still valid.
 * Returns 'active' | 'expired' | null (couldn't tell — e.g. server down).
 * Used both for the status pill on each card and as the gate that keeps an
 * expired playlist from ever opening into the Hub.
 */
async function xtreamStatus(url) {
  const c = Xtream.parseUrl(url);
  if (!c) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const r = await fetch(
      `${c.base}/player_api.php?username=${encodeURIComponent(c.username)}&password=${encodeURIComponent(c.password)}`,
      { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal }
    );
    clearTimeout(timer);
    const info = await r.json();
    const ui = info?.user_info || {};
    const st = String(ui.status || '').toLowerCase();
    if (st === 'expired' || st === 'disabled' || st === 'banned') return 'expired';
    const exp = Number(ui.exp_date) || 0;
    if (exp && exp * 1000 < Date.now()) return 'expired';
    return 'active';
  } catch (e) { return null; }
}

export default function PlaylistsScreen({ route, navigation }) {
  const { width: winW, height: winH } = useWindowDimensions();
  const { t } = useI18n();
  const { mac, portalLoginUrl, status } = useDevice();
  const { openPlaylist, plName } = useBrowse();
  const { forgetLive } = usePlayback();

  const [lists, setLists] = useState(null);
  const [opening, setOpening] = useState(false);
  const [openStage, setOpenStage] = useState('connecting'); // which BootSplash phrase to show — see handleOpen
  const [plStatus, setPlStatus] = useState({}); // id → 'active' | 'expired' | undefined
  const [expiredPop, setExpiredPop] = useState(false); // styled popup instead of a bare error line
  // Every OTHER error on this page (load failure, open failure, network,
  // server 500…) used to render as a plain red line of text — easy to miss
  // and inconsistent with the rest of the app's styled dialogs. One popup
  // now covers all of them, with an optional Retry that re-runs whatever
  // failed.
  const [errorPop, setErrorPop] = useState(null); // { message, retry } | null
  const signatureRef = useRef(null);
  const openingRef = useRef(false);

  // Hardware back on the Playlists screen: an open popup closes first (this
  // used to be RN <Modal>'s own back-button interception via onRequestClose,
  // lost when the popups moved to plain overlay Views — see the JSX below).
  // With nothing open, back goes to the Hub (not into Movies/Series left in
  // the stack), only when a playlist is already active.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (expiredPop) { setExpiredPop(false); return true; }
        if (errorPop) { setErrorPop(null); return true; }
        if (plName) { navigation.replace('Hub'); return true; }
        return false;
      });
      return () => sub.remove();
    }, [expiredPop, errorPop, plName, navigation])
  );

  const handleOpen = useCallback(async (pl) => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setOpenStage('connecting');
    try {
      // Switching to a DIFFERENT playlist must forget the previous one's last
      // channel — otherwise Live TV on the new playlist auto-resumed whatever
      // was last playing on the OLD one, bleeding channels across playlists.
      if (pl.name !== plName) forgetLive();
      setOpenStage('loadingPlaylist');
      const res = await api.getPlaylistUrl(pl.id, mac, null);
      // Gate here — not just on the card pills — so the launch auto-connect
      // is covered too: an expired playlist must never reach the Hub.
      setOpenStage('verifyingAccount');
      const st = await xtreamStatus(res.url);
      setPlStatus((m) => ({ ...m, [pl.id]: st }));
      if (st === 'expired') {
        setExpiredPop(true);
        openingRef.current = false;
        setOpening(false);
        return;
      }
      setOpenStage('loadingCategories');
      await openPlaylist(pl, res.url);
      // Remember the choice so the next launch reconnects to THIS playlist,
      // not blindly to the first one in the list.
      Store.setLastPlaylistId(pl.id);
      // Pull this playlist's watch data (favorites / recent / resume) from
      // the DPX API before the Hub shows — this is what restores everything
      // after an uninstall or factory reset. Offline it's a no-op.
      setOpenStage('syncingData');
      await Store.startSync(pl.id, mac);
      navigation.replace('Hub');
    } catch (e) {
      openingRef.current = false;
      setOpening(false);
      setErrorPop({ message: e.error || t('cantOpenPlaylist'), retry: () => handleOpen(pl) });
    }
  }, [mac, openPlaylist, navigation, plName, forgetLive, t]);

  // Background status check for every card's pill (CONNECTED is derived from
  // plName at render time; this only distinguishes ACTIVE vs EXPIRED).
  const checkStatuses = useCallback((listsArr) => {
    (listsArr || []).forEach(async (pl) => {
      try {
        const res = await api.getPlaylistUrl(pl.id, mac, null);
        const st = await xtreamStatus(res.url);
        if (st) setPlStatus((m) => ({ ...m, [pl.id]: st }));
      } catch (e) { /* leave unknown */ }
    });
  }, [mac]);

  // On launch, if a playlist already exists, skip this screen and go straight
  // to the Hub (Windows/Samsung behavior). "Change Playlist" from the Hub
  // passes noAuto so the user can actually pick.
  const autoRef = useRef(!route.params?.noAuto);

  const load = useCallback(async () => {
    try {
      const res = await api.getPlaylists(mac);
      const newLists = res.playlists || [];
      signatureRef.current = JSON.stringify(newLists);
      // Set the list BEFORE attempting auto-open: if the auto-open is blocked
      // (expired playlist), the user lands on a populated list with the error
      // showing, instead of an empty screen.
      setLists(newLists);
      checkStatuses(newLists);
      if (autoRef.current && newLists.length >= 1) {
        autoRef.current = false;
        // Reconnect to the playlist the user was actually using last time —
        // auto-opening [0] silently dumped a playlist-2 user back on
        // playlist 1 after every app restart.
        const savedId = await Store.getLastPlaylistId();
        const pick = newLists.find((p) => String(p.id) === String(savedId)) || newLists[0];
        handleOpen(pick);
        return;
      }
      autoRef.current = false;
    } catch (e) { setErrorPop({ message: e.error || t('cantLoadPlaylists'), retry: load }); }
  }, [mac, handleOpen, checkStatuses, t]);

  // Load once per device — NOT whenever `load` changes identity.
  //
  // `load` depends on `handleOpen`, which depends on `openPlaylist` and
  // `forgetLive`. Those are plain functions inside their providers, whose
  // context value is a fresh object every render, so they get a new identity
  // on each provider render. Depending on `load` here therefore looped:
  // load() → handleOpen() → openPlaylist() → Browse state changes → provider
  // re-renders → new openPlaylist → new handleOpen → new load → this effect
  // fires again → another getPlaylists + a getPlaylistUrl per playlist. That
  // ran flat out and tripped the device rate limit ("Too many requests").
  const loadRef = useRef(load);
  loadRef.current = load;
  const handleOpenRef = useRef(handleOpen);
  handleOpenRef.current = handleOpen;
  useEffect(() => { loadRef.current(); }, [mac]);

  // Watch for a playlist added from the portal, so it appears without the
  // customer refreshing anything.
  //
  // useFocusEffect, NOT useEffect: this screen stays mounted in the navigator
  // once you move on to the Hub, so a plain effect kept polling for the whole
  // session — every 8s, forever, per device. Now it runs only while the screen
  // is actually on top and stops the instant you leave it.
  //
  // (handleOpen is read through a ref for the same reason as the load effect
  // above — its identity used to change on every provider render.)
  useFocusEffect(
    useCallback(() => {
      const id = setInterval(async () => {
        if (openingRef.current) return;
        try {
          const res = await api.getPlaylists(mac);
          const newLists = res.playlists || [];
          const sig = JSON.stringify(newLists);
          if (sig !== signatureRef.current) {
            signatureRef.current = sig;
            setLists(newLists);
            checkStatuses(newLists);
            if (newLists.length >= 1) { handleOpenRef.current(newLists[0]); return; }
          }
        } catch (e) { /* silent — keep the last good list */ }
      }, POLL_MS);
      return () => clearInterval(id);
    }, [mac, checkStatuses])
  );

  // Same BootSplash the app shows from launch (App.js) through the device
  // check — this used to be its own differently-styled screen (first a plain
  // navy "Connecting to DPX…" box, then a black-logo variant), which read as
  // a second, different-looking load right after the real one. One screen
  // now, start to finish, until Hub appears.
  if (opening) return <BootSplash status={t(openStage)} />;

  return (
    <View style={styles.root}>
      <LivingBackground />

      {/* ── LEFT PANEL — playlists ── */}
      <View style={styles.left}>
        <View style={styles.header}>
          <Text style={styles.brand}><Text style={styles.brandDpx}>DPX</Text> <Text style={styles.brandPlayer}>PLAYER</Text></Text>
          {status ? (
            <Text style={[styles.badge, status === 'active' ? styles.badgeActive : status === 'trial' ? styles.badgeTrial : styles.badgeExpired]}>
              {status === 'active' ? t('activeShort') : status === 'trial' ? t('trialShort') : status === 'suspended' ? t('suspended') : t('expired')}
            </Text>
          ) : null}
        </View>
        <View style={styles.sectionRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Ionicons name="list-outline" size={IS_TV ? 14 : 12} color={COLORS.muted} style={{ marginRight: 6 }} />
            <Text style={styles.section}>{t('playlist')}</Text>
          </View>
          <Text style={styles.sectionCount}>{lists ? `${lists.length} ${lists.length === 1 ? t('playlistOne') : t('playlistMany')}` : ''}</Text>
        </View>

        {!lists ? (
          <ActivityIndicator color={COLORS.gold} style={{ marginTop: 30 }} />
        ) : lists.length === 0 ? (
          // ScrollView, not a plain View: the disclaimer box's bottom border
          // used to get cut off on shorter screens (phone landscape, small
          // TVs) — this whole block sat in a flex:1 View with no way to
          // scroll, so anything that didn't fit was simply clipped past the
          // visible edge instead of reachable. flexGrow (not flex) on the
          // content container keeps it centered when everything DOES fit,
          // same as before, while still allowing scroll when it doesn't.
          <ScrollView contentContainerStyle={styles.empty} showsVerticalScrollIndicator={false}>
            <Ionicons name="tv-outline" size={36} color={COLORS.muted} style={{ marginBottom: 8 }} />
            <Text style={styles.emptyText}>{t('noPlaylists')}</Text>
            <TVFocusable style={styles.btnPrimary} onPress={() => Linking.openURL(portalLoginUrl)} hasTVPreferredFocus>
              <Text style={styles.btnPrimaryText}>{t('openMyPortal')}</Text>
            </TVFocusable>

            <View style={styles.disclaimer}>
              <View style={styles.disclaimerTitleRow}>
                <Ionicons name="warning-outline" size={IS_TV ? 15 : 13} color={COLORS.gold} />
                <Text style={styles.disclaimerTitle}>{t('disclaimerTitle')}</Text>
              </View>
              <Text style={styles.disclaimerText}>
                {t('disclaimerBody1')}<Text style={{ fontWeight: '800', color: COLORS.text }}>{t('disclaimerBodyBold')}</Text>{t('disclaimerBody2')}
              </Text>
            </View>
          </ScrollView>
        ) : (
          <FlatList
            data={lists}
            keyExtractor={(pl) => String(pl.id)}
            contentContainerStyle={styles.cardGrid}
            renderItem={({ item, index }) => (
              // focusScale={1}: the default 5% scale-on-focus pushed this
              // card past its container's clip bounds — same recurring
              // Android-TV bug as the channel rows/poster grid/catch-up rows
              // elsewhere in the app (see TVFocusable.js's comment on
              // focusScale). Left the focused card's border rendering as a
              // stray fragment on one edge instead of a clean box. The gold
              // border/background color change alone still reads as
              // "focused" without any scale at all.
              <TVFocusable style={styles.card} focusScale={1} activeOpacity={0.85} onPress={() => handleOpen(item)} hasTVPreferredFocus={index === 0}>
                <Ionicons name="tv-outline" size={IS_TV ? 20 : 15} color={COLORS.gold} style={{ marginBottom: IS_TV ? 6 : 4, opacity: 0.9 }} />
                <Text style={styles.cardName} numberOfLines={1}>{item.name}</Text>
                <View style={styles.cardBottom}>
                  {/* Three states: CONNECTED = the playlist in use right now;
                      ACTIVE = valid on its server but not the chosen one;
                      EXPIRED = its Xtream account has lapsed (blocked from
                      opening the Hub in handleOpen). */}
                  {item.name === plName ? <Text style={styles.pill}>{t('connected')}</Text>
                    : plStatus[item.id] === 'expired' ? <Text style={[styles.pill, styles.pillExpired]}>{t('expiredShort')}</Text>
                    : plStatus[item.id] === 'active' ? <Text style={[styles.pill, styles.pillActive]}>{t('activeShort')}</Text>
                    : <View />}
                  <Text style={styles.open}>▶ {t('open')}</Text>
                </View>
              </TVFocusable>
            )}
          />
        )}
      </View>

      {/* ── RIGHT PANEL — device info (shared with Hub) ── */}
      <DeviceInfoPanel />

      {/* Expired-playlist popup — same card language as the resume/PIN
          modals. Replaces a bare red error line that was easy to miss and
          didn't tell the user what to actually DO about it.
          Plain absolute View, not RN's <Modal> — this app is landscape-
          locked, and Modal presents a real second UIViewController, which
          crashes with EXC_CRASH/SIGABRT on iOS during orientation
          negotiation. This overlay pattern is what the rest of the app
          already uses (see PlayerScreen's track/style panels). */}
      {expiredPop ? (
        <View style={[styles.popBackdrop, { position: 'absolute', top: 0, left: 0, width: winW, height: winH }]}>
          <View style={styles.popCard}>
            <LinearGradient colors={['#1a2436', '#0d1420']} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
            <LinearGradient colors={[COLORS.red, 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.popTopEdge} />
            <View style={styles.popIconRing}>
              <Ionicons name="warning" size={IS_TV ? 26 : 22} color={COLORS.red} />
            </View>
            <Text style={styles.popTitle}>{t('playlistExpiredTitle')}</Text>
            <Text style={styles.popMsg}>{t('playlistExpired')}</Text>
            <View style={styles.popActions}>
              <TVFocusable style={styles.popBtnPrimary} onPress={() => { setExpiredPop(false); Linking.openURL(portalLoginUrl); }} hasTVPreferredFocus>
                <Text style={styles.popBtnPrimaryText}>{t('openMyPortal')}</Text>
              </TVFocusable>
              <TVFocusable style={styles.popBtnGhost} onPress={() => setExpiredPop(false)}>
                <Text style={styles.popBtnGhostText}>{t('cancel')}</Text>
              </TVFocusable>
            </View>
          </View>
        </View>
      ) : null}

      {/* Generic error popup — every other failure on this page (load,
          open, network) instead of a bare red line of text. */}
      {errorPop ? (
        <View style={[styles.popBackdrop, { position: 'absolute', top: 0, left: 0, width: winW, height: winH }]}>
          <View style={styles.popCard}>
            <LinearGradient colors={['#1a2436', '#0d1420']} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
            <LinearGradient colors={[COLORS.red, 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.popTopEdge} />
            <View style={styles.popIconRing}>
              <Ionicons name="warning" size={IS_TV ? 26 : 22} color={COLORS.red} />
            </View>
            <Text style={styles.popTitle}>{t('errorTitle')}</Text>
            <Text style={styles.popMsg}>{errorPop?.message}</Text>
            <View style={styles.popActions}>
              <TVFocusable
                style={styles.popBtnPrimary}
                onPress={() => { const retry = errorPop?.retry; setErrorPop(null); retry?.(); }}
                hasTVPreferredFocus
              >
                <Text style={styles.popBtnPrimaryText}>{t('tryAgain')}</Text>
              </TVFocusable>
              <TVFocusable style={styles.popBtnGhost} onPress={() => setErrorPop(null)}>
                <Text style={styles.popBtnGhostText}>{t('cancel')}</Text>
              </TVFocusable>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: '#060a12' },

  // TV: bigger paddings (overscan crops the edges) and a larger type scale —
  // the phone-sized card looked like a lost postage stamp on a 55" panel.
  left: { flex: 1, paddingTop: IS_TV ? 26 : 14, paddingHorizontal: IS_TV ? 32 : 18, paddingBottom: 12, borderRightWidth: 1, borderRightColor: 'rgba(255,192,31,0.1)' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: IS_TV ? 18 : 12 },
  brand: { fontSize: IS_TV ? 23 : 19 },
  brandDpx: { color: COLORS.gold, fontWeight: '900', letterSpacing: 1 },
  brandPlayer: { color: COLORS.text, fontWeight: '300', letterSpacing: 3 },
  badge: { fontSize: 11, fontWeight: '700', paddingHorizontal: 13, paddingVertical: 4, borderRadius: 20, letterSpacing: 1, textTransform: 'uppercase', borderWidth: 1, overflow: 'hidden' },
  badgeActive: { color: COLORS.green, backgroundColor: 'rgba(46,204,113,.15)', borderColor: 'rgba(46,204,113,.3)' },
  badgeTrial: { color: COLORS.gold, backgroundColor: 'rgba(255,192,31,.15)', borderColor: 'rgba(255,192,31,.3)' },
  badgeExpired: { color: COLORS.red, backgroundColor: 'rgba(240,82,75,.15)', borderColor: 'rgba(240,82,75,.3)' },
  sectionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: 'rgba(255,192,31,.08)', paddingBottom: 8, marginBottom: IS_TV ? 18 : 12 },
  section: { color: COLORS.muted, fontSize: IS_TV ? 13 : 11.5, letterSpacing: 2 },
  sectionCount: { color: COLORS.muted, fontSize: IS_TV ? 12.5 : 11 },
  cardGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: IS_TV ? 14 : 10 },
  // Same transparent-card language as the Live TV / Movies / Series lists
  // (BrowseScreen's ChannelRow/poster tiles: rgba(255,255,255,0.04) fill,
  // neutral COLORS.border edge) instead of this screen's own solid navy
  // card + permanent gold-tinted border — that border never actually
  // changed on focus, so a focused card and an idle one looked almost the
  // same. A neutral idle border makes TVFocusable's default gold focus ring
  // (see components/TVFocusable.js) read clearly, same as everywhere else.
  card: {
    width: IS_TV ? 190 : 140, minHeight: IS_TV ? 92 : 68,
    backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: IS_TV ? 12 : 10,
    borderWidth: 1, borderColor: COLORS.border,
    padding: IS_TV ? 12 : 9, justifyContent: 'space-between',
  },
  cardIco: { fontSize: IS_TV ? 20 : 15, marginBottom: IS_TV ? 6 : 4, opacity: 0.9 },
  cardName: { color: COLORS.text, fontSize: IS_TV ? 14.5 : 12, fontWeight: '800' },
  // Stacked, not side-by-side — at the card's new smaller width a status
  // pill next to "▶ Open" was too tight to fit without wrapping/overflow.
  cardBottom: { alignItems: 'flex-start', gap: IS_TV ? 5 : 4, marginTop: IS_TV ? 7 : 5 },
  pill: { color: COLORS.green, fontSize: IS_TV ? 10 : 8, fontWeight: '700', letterSpacing: 0.5, backgroundColor: 'rgba(53,194,107,.15)', borderColor: 'rgba(53,194,107,.3)', borderWidth: 1, borderRadius: 999, paddingHorizontal: IS_TV ? 9 : 6, paddingVertical: IS_TV ? 3 : 2, overflow: 'hidden', textTransform: 'uppercase' },
  pillActive: { color: COLORS.gold, backgroundColor: 'rgba(255,192,31,.14)', borderColor: 'rgba(255,192,31,.35)' },
  pillExpired: { color: COLORS.red, backgroundColor: 'rgba(240,82,75,.14)', borderColor: 'rgba(240,82,75,.35)' },
  open: { color: COLORS.gold, fontWeight: '800', fontSize: IS_TV ? 12.5 : 10.5 },
  // flexGrow (not flex) — this is a ScrollView's contentContainerStyle now,
  // not a plain View's own layout: flexGrow lets it still center content
  // vertically when everything fits, without breaking the ability to scroll
  // when it doesn't (a plain flex:1 view fixes height and just clips).
  empty: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, paddingVertical: 20 },
  emptyText: { color: COLORS.muted, textAlign: 'center', marginBottom: 14, lineHeight: 18, fontSize: 13 },
  btnPrimary: { backgroundColor: COLORS.gold, paddingVertical: 10, paddingHorizontal: 20, borderRadius: 10 },
  btnPrimaryText: { color: '#201500', fontWeight: '800', fontSize: 13 },
  disclaimer: {
    marginTop: 24, padding: 16, borderRadius: 14, backgroundColor: 'rgba(255,192,31,0.05)',
    borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.25)', maxWidth: 560,
  },
  disclaimerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 6 },
  disclaimerTitle: { fontSize: 14, fontWeight: '800', color: COLORS.gold, letterSpacing: 0.3 },
  disclaimerText: { fontSize: 12.5, lineHeight: 19, color: COLORS.text2 },

  // ── Expired-playlist popup ──
  popBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,.78)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  popCard: {
    width: IS_TV ? 440 : 380, maxWidth: '100%', borderRadius: 20, borderWidth: 1.5, borderColor: 'rgba(240,82,75,.35)',
    padding: IS_TV ? 26 : 20, alignItems: 'center', overflow: 'hidden',
  },
  popTopEdge: { position: 'absolute', top: 0, left: 0, right: 0, height: 3 },
  popIconRing: {
    width: IS_TV ? 52 : 44, height: IS_TV ? 52 : 44, borderRadius: IS_TV ? 26 : 22, marginBottom: 8,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(240,82,75,0.1)', borderWidth: 1.5, borderColor: 'rgba(240,82,75,0.4)',
  },
  popTitle: { color: COLORS.text, fontSize: IS_TV ? 19 : 17, fontWeight: '800', textAlign: 'center' },
  popMsg: { color: COLORS.text2, fontSize: IS_TV ? 14 : 12.5, lineHeight: IS_TV ? 20 : 18, marginTop: 8, textAlign: 'center' },
  popActions: { marginTop: 18, alignSelf: 'stretch', gap: 9 },
  popBtnPrimary: { backgroundColor: COLORS.gold, borderRadius: 12, paddingVertical: IS_TV ? 13 : 11, alignItems: 'center' },
  popBtnPrimaryText: { color: '#201500', fontWeight: '900', fontSize: IS_TV ? 15 : 14 },
  popBtnGhost: { backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', borderRadius: 12, paddingVertical: IS_TV ? 12 : 10, alignItems: 'center' },
  popBtnGhostText: { color: COLORS.text2, fontWeight: '700', fontSize: IS_TV ? 13.5 : 12.5 },
});
