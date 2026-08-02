import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, BackHandler, ActivityIndicator, Linking, Platform, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, {
  Rect, Line, Circle, Path, Polygon, Polyline, Defs, RadialGradient, Stop,
  Text as SvgText, LinearGradient as SvgLinearGradient,
} from 'react-native-svg';

import { LinearGradient } from 'expo-linear-gradient';
import { COLORS, APP_VERSION } from '../config';
import { useI18n } from '../i18n';
import { useDevice } from '../context/DeviceContext';
import { useBrowse } from '../context/BrowseContext';
import { usePlayback } from '../context/PlaybackContext';
import * as Xtream from '../xtream';
import LivingBackground from '../components/LivingBackground';
import TVFocusable from '../components/TVFocusable';
import { IS_TV } from '../tv';

const G = COLORS.gold;

/**
 * The "DPX" wordmark with Windows' vertical gold gradient (.hrl-dpx:
 * linear-gradient(180deg,#FFD452,#FFB800 55%,#C98F00) clipped to the text).
 * React Native can't gradient-fill a <Text>, so this draws it as SVG text —
 * react-native-svg is already a dependency for the icons. The box is sized
 * generously off the font size so the glyphs can't clip.
 */
function GoldWordmark({ size }) {
  const w = size * 3.4;
  const h = size * 1.3;
  return (
    <Svg width={w} height={h}>
      <Defs>
        <SvgLinearGradient id="goldWord" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#FFD452" />
          <Stop offset="0.55" stopColor="#FFB800" />
          <Stop offset="1" stopColor="#C98F00" />
        </SvgLinearGradient>
      </Defs>
      <SvgText
        fill="url(#goldWord)"
        fontSize={size}
        fontWeight="900"
        letterSpacing={3}
        x={w / 2}
        y={size}
        textAnchor="middle"
      >
        DPX
      </SvgText>
    </Svg>
  );
}

// Dim gray for unfocused tiles — matches the Tizen sibling app's
// `.hub-tile { color: rgba(255,255,255,0.55) }` exactly, so icon/label read
// the same "barely there until focused" way on both apps.
const TILE_DIM = 'rgba(255,255,255,0.55)';

/* ── Gold line icons (1:1 with the Windows hub SVGs). `color` follows focus —
   dim gray unfocused, gold focused — passed down from Tile, not hardcoded. ── */
function IcoLive({ s = 46, color = G }) {
  return (
    <Svg width={s} height={s} viewBox="0 0 80 80" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Rect x="6" y="8" width="68" height="48" rx="5" />
      <Line x1="26" y1="72" x2="54" y2="72" />
      <Line x1="40" y1="56" x2="40" y2="72" />
      <Polygon points="28,20 28,44 56,32" fill={color} stroke="none" />
    </Svg>
  );
}
function IcoMovies({ s = 46, color = G }) {
  return (
    <Svg width={s} height={s} viewBox="0 0 80 80" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Rect x="6" y="26" width="68" height="48" rx="4" />
      <Rect x="6" y="10" width="68" height="20" rx="4" />
      <Line x1="24" y1="10" x2="28" y2="30" /><Line x1="42" y1="10" x2="46" y2="30" /><Line x1="60" y1="10" x2="64" y2="30" />
    </Svg>
  );
}
function IcoSeries({ s = 46, color = G }) {
  return (
    <Svg width={s} height={s} viewBox="0 0 80 80" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Rect x="6" y="6" width="68" height="18" rx="4" />
      <Rect x="6" y="30" width="68" height="18" rx="4" />
      <Rect x="6" y="54" width="68" height="18" rx="4" />
      <Polygon points="14,10 14,24 23,17" fill={color} stroke="none" />
      <Polygon points="14,34 14,48 23,41" fill={color} stroke="none" />
      <Polygon points="14,58 14,72 23,65" fill={color} stroke="none" />
      <Line x1="27" y1="17" x2="56" y2="17" />
      <Line x1="27" y1="41" x2="56" y2="41" />
      <Line x1="27" y1="65" x2="56" y2="65" />
    </Svg>
  );
}
function IcoSettings({ s = 46, color = G }) {
  return (
    <Svg width={s} height={s} viewBox="0 0 80 80" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Circle cx="40" cy="40" r="12" />
      <Path d="M40 6v12M40 62v12M6 40h12M62 40h12M16.7 16.7l8.5 8.5M54.8 54.8l8.5 8.5M16.7 63.3l8.5-8.5M54.8 25.2l8.5-8.5" />
    </Svg>
  );
}
function IcoChange({ s = 46, color = G }) {
  return (
    <Svg width={s} height={s} viewBox="0 0 80 80" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Polyline points="14,26 66,26" /><Polyline points="52,14 66,26 52,38" />
      <Polyline points="66,54 14,54" /><Polyline points="28,42 14,54 28,66" />
    </Svg>
  );
}
function IcoRefresh({ s = 26 }) {
  return (
    <Svg width={s} height={s} viewBox="0 0 60 60" fill="none" stroke={G} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M52 30A22 22 0 1 1 42 11" /><Polyline points="42,4 42,14 32,14" />
    </Svg>
  );
}
function IcoExit({ s = 26 }) {
  return (
    <Svg width={s} height={s} viewBox="0 0 60 60" fill="none" stroke={G} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M23 8H12a4 4 0 0 0-4 4v36a4 4 0 0 0 4 4h11" />
      <Polyline points="38,18 52,30 38,42" /><Line x1="52" y1="30" x2="24" y2="30" />
    </Svg>
  );
}

/**
 * Hub tile — v3. Matches the Tizen sibling app's `.hub-tile` recipe exactly
 * (main.css:1147-1218 in the Studio project) instead of inventing a separate
 * "glass card" look: unfocused tiles are near-invisible (faint white
 * background + faint border, dim gray icon/label), and focus is a flat warm
 * gold wash + solid gold border + gold icon/label — no gradient fill, no
 * glow ring, nothing beyond what the Samsung app already does.
 */
function Tile({ big, Icon, iconSize, name, onPress, hasTVPreferredFocus }) {
  const [focused, setFocused] = useState(false);
  return (
    <TVFocusable
      style={[styles.tileWrap, big && styles.tileWrapBig, focused && styles.tileWrapFocused]}
      activeOpacity={0.85}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      hasTVPreferredFocus={hasTVPreferredFocus}
    >
      <View style={styles.iconWrap}>
        <Icon s={iconSize} color={focused ? G : TILE_DIM} />
      </View>
      <Text
        style={[styles.tileName, big && styles.tileNameBig, focused && styles.tileNameFocused]}
        numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}
      >
        {name}
      </Text>
    </TVFocusable>
  );
}

export default function HubScreen({ navigation }) {
  const { width: winW, height: winH } = useWindowDimensions();
  const { t } = useI18n();
  const { status, statusData, refresh, portalLoginUrl } = useDevice();
  const { stopLive } = usePlayback();
  const { plName, refreshPlaylist } = useBrowse();
  const [clock, setClock] = useState('');
  const [pl, setPl] = useState(null); // the PLAYLIST's own status/expiry from Xtream (not the device trial)
  const [refreshing, setRefreshing] = useState(false);
  const [expiredPop, setExpiredPop] = useState(false);

  // Closes the expired-playlist popup on hardware back — this used to be RN
  // <Modal>'s own back-button interception via onRequestClose, lost when the
  // popup moved to a plain overlay View (see the JSX below).
  useEffect(() => {
    if (!expiredPop) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setExpiredPop(false); return true; });
    return () => sub.remove();
  }, [expiredPop]);

  useEffect(() => {
    const tick = () => setClock(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    tick();
    const id = setInterval(tick, 20000);
    return () => clearInterval(id);
  }, []);

  // Fetch the IPTV playlist's own account info — this is the playlist expiry,
  // distinct from the DPX device trial shown in the top-bar chip. Returns
  // whether the playlist itself is expired, so callers (onRefresh) can react.
  // Stores raw/numeric data only — NOT pre-translated strings. Translating at
  // fetch time (e.g. baking `t('activeShort')` into state) meant the label
  // stayed frozen in whatever language was active when the request finished;
  // switching languages afterward wouldn't touch that stored string, which is
  // what read as values "disappearing/wrong" after a language change. Every
  // translated bit of this card is now derived at render time from `pl`, so
  // it always reflects the CURRENT language immediately, no re-fetch needed.
  async function loadPlInfo() {
    try {
      const info = await Xtream.getInfo();
      const ui = info?.user_info || {};
      const status = String(ui.status || '').toLowerCase();
      const active = status === 'active';
      const expByDate = ui.exp_date && Number(ui.exp_date) * 1000 < Date.now();
      const isExpired = status === 'expired' || status === 'disabled' || status === 'banned' || expByDate;
      setPl({
        username: ui.username || Xtream.creds().username || '—',
        statusRaw: ui.status || '',
        active,
        isLifetime: !ui.exp_date && !!ui.status,
        expMs: ui.exp_date ? Number(ui.exp_date) * 1000 : null,
        activeConn: ui.active_cons != null ? String(ui.active_cons) : '0',
        maxConn: ui.max_connections != null ? String(ui.max_connections) : '—',
      });
      return isExpired;
    } catch (e) {
      return false; // panel unreachable — don't kick the user out on a network blip
    }
  }

  useEffect(() => { loadPlInfo(); }, []);

  // "Refresh" = reload the PLAYLIST (drop cached channels/VOD, re-fetch category
  // lists + playlist status), plus a device status re-check. If the panel now
  // reports the playlist itself as expired, this used to just silently fetch
  // empty/error data — Browse's list rendering then choked on the shape and
  // crashed the whole app. Now it's caught here and routed back to Playlists
  // with a proper message, before anything tries to render.
  //
  // loadPlInfo() is deliberately run ALONE first, not bundled into the
  // Promise.all below. refreshPlaylist() fires 3 concurrent category-list
  // requests at the panel; running the account-info request (which is what
  // active_cons/max_connections come from) at the exact same moment made
  // some panels return an incomplete response for it — max_connections came
  // back fine but active_cons came back empty, which read as the connection
  // count being wrongly stuck at 0 after every refresh even though nothing
  // about the actual account had changed. refresh() (DPX's own device-trial
  // check) hits a completely different server, so it's harmless to keep
  // alongside refreshPlaylist().
  async function onRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const isExpired = await loadPlInfo();
      await Promise.all([
        refreshPlaylist().catch(() => {}),
        refresh().catch(() => {}),
      ]);
      if (isExpired) { setExpiredPop(true); return; }
    } finally {
      setRefreshing(false);
    }
  }

  const statusText = status === 'active'
    ? (statusData?.is_lifetime ? t('activeLifetime') : `${t('activeShort')} · ${statusData?.days_left ?? '?'} ${t('daysLeft')}`)
    : status === 'trial' ? `${t('trialShort')} · ${statusData?.trial_days_left ?? '?'} ${t('daysLeft')}`
    : status === 'expired' ? t('expired') : status === 'suspended' ? t('suspended') : (status || '—');

  const chipStyle = status === 'active' ? styles.chipActive : status === 'trial' ? styles.chipTrial : styles.chipExpired;

  return (
    <View style={styles.root}>
      <LivingBackground />

      {/* ── LEFT — header + tile grid ── */}
      <View style={styles.left}>
        <View style={styles.header}>
          <Text style={styles.brand}><Text style={styles.brandDpx}>DPX</Text> <Text style={styles.brandPlayer}>PLAYER</Text></Text>
          <View style={styles.headerRight}>
            <Text style={[styles.chip, chipStyle]}>{statusText}</Text>
            <Text style={styles.clock}>{clock}</Text>
          </View>
        </View>

        <View style={styles.gridRow}>
          <Tile big hasTVPreferredFocus Icon={IcoLive} iconSize={IS_TV ? 80 : 50} name={t('liveTv')} onPress={() => navigation.navigate('Browse', { tab: 'live' })} />
          <View style={styles.rightCol}>
            <View style={styles.tileRow}>
              <Tile Icon={IcoMovies} iconSize={IS_TV ? 46 : 28} name={t('movies')} onPress={() => navigation.navigate('Browse', { tab: 'movies' })} />
              <Tile Icon={IcoSeries} iconSize={IS_TV ? 46 : 28} name={t('series')} onPress={() => navigation.navigate('Browse', { tab: 'series' })} />
            </View>
            <View style={styles.tileRow}>
              <Tile Icon={IcoSettings} iconSize={IS_TV ? 46 : 28} name={t('settings')} onPress={() => navigation.navigate('Settings')} />
              <Tile Icon={IcoChange} iconSize={IS_TV ? 46 : 28} name={t('changePlaylist')} onPress={() => navigation.replace('Playlists', { noAuto: true })} />
            </View>
          </View>
        </View>
      </View>

      {/* ── RIGHT — big logo + current playlist + refresh/portal ── */}
      <View style={styles.right}>
        {/* Windows .hub-right: a vertical tint wash… */}
        <LinearGradient
          colors={['rgba(20,32,58,0.35)', 'rgba(8,12,18,0.15)']}
          start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        {/* …and the gold seam down the join (.hub-right::after), fading out at
            both ends rather than running the full height. */}
        <LinearGradient
          colors={['transparent', G, 'transparent']}
          start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }}
          style={styles.goldSeam}
        />
        <View style={styles.rightLogo}>
          <GoldWordmark size={IS_TV ? 44 : 36} />
          <Text style={styles.rlPlayer}>PLAYER</Text>
        </View>

        <View style={styles.riInfo}>
          <Text style={styles.riLabel}>{t('currentPlaylist')}</Text>
          <Text style={styles.riValue} numberOfLines={1}>{plName || '—'}</Text>
          {pl ? (
            <View style={styles.riRows}>
              <View style={styles.riRow}>
                <Text style={styles.riRowLabel} numberOfLines={1}>{t('plUsername')}</Text>
                <Text style={styles.riRowVal} numberOfLines={1}>{pl.username}</Text>
              </View>
              <View style={styles.riRow}>
                <Text style={styles.riRowLabel} numberOfLines={1}>{t('expires')}</Text>
                <Text style={styles.riRowVal} numberOfLines={1}>
                  {pl.expMs ? new Date(pl.expMs).toLocaleDateString() : pl.isLifetime ? t('activeLifetime') : '—'}
                </Text>
              </View>
              <View style={styles.riRow}>
                <Text style={styles.riRowLabel} numberOfLines={1}>{t('status')}</Text>
                <Text style={[styles.riRowVal, pl.active ? { color: COLORS.green } : { color: COLORS.red }]} numberOfLines={1}>
                  {pl.active ? t('activeShort') : (pl.statusRaw || '—')}
                </Text>
              </View>
              <View style={styles.riRow}>
                <Text style={styles.riRowLabel} numberOfLines={1}>{t('maxConnections')}</Text>
                <Text style={styles.riRowVal} numberOfLines={1}>{`${pl.activeConn}/${pl.maxConn}`}</Text>
              </View>
            </View>
          ) : null}
        </View>

        <View style={styles.riBtns}>
          <TVFocusable style={styles.rbtn} activeOpacity={0.85} onPress={onRefresh} disabled={refreshing}>
            {refreshing ? <ActivityIndicator color={G} size="small" /> : <IcoRefresh />}
            <Text style={styles.rbtnText}>{t('refresh')}</Text>
          </TVFocusable>
          {/* Exit is Android-only. iOS has no sanctioned way for an app to
              quit itself — BackHandler.exitApp() is a no-op there, and calling
              exit(0) gets an app REJECTED from the App Store (Apple treats
              self-termination as a crash; the HIG says users leave via the
              home gesture). A visible button that does nothing is itself a
              rejection reason, so it's hidden on iOS entirely. */}
          {Platform.OS !== 'ios' ? (
            <TVFocusable
              style={styles.rbtn}
              activeOpacity={0.85}
              onPress={() => {
                // Belt-and-braces: BrowseScreen already stops the shared live
                // player on every path away from Live TV, but Exit is reachable
                // from other states too (deep link, resumed-from-background)
                // where that cleanup may never have run. Guarantee the stream
                // is actually released — not just the Activity finished — so
                // Exit doesn't leave a channel silently pulling from the panel.
                stopLive();
                // REVERTED from react-native-exit-app's Process.killProcess():
                // that made Exit close the process outright, but Google Play
                // Protect flags any freshly-signed, zero-reputation sideloaded
                // APK containing a self-process-kill call as a "harmful app" —
                // customers would hit that warning on every install. Plain
                // BackHandler.exitApp() (finish the Activity) is the tradeoff
                // chosen instead: the process may still be cached in Android's
                // recents afterward, but nothing scares users at install time.
                BackHandler.exitApp();
              }}
            >
              <IcoExit />
              <Text style={styles.rbtnText}>{t('exit')}</Text>
            </TVFocusable>
          ) : null}
        </View>

        <Text style={styles.version}>v{APP_VERSION}</Text>
      </View>

      {/* Refresh discovering the PLAYLIST (not the device) has expired — this
          used to just fail silently mid-refresh, and Browse then crashed
          trying to render the panel's error response as a channel list.
          Same styled popup as the Playlists page, then sends the user back
          there instead of leaving them stuck on a broken Hub.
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
              <TVFocusable style={styles.popBtnGhost} onPress={() => { setExpiredPop(false); navigation.replace('Playlists', { noAuto: true }); }}>
                <Text style={styles.popBtnGhostText}>{t('changePlaylist')}</Text>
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

  left: IS_TV
    ? { flex: 1, paddingTop: 26, paddingHorizontal: 34, paddingBottom: 26 }
    : { flex: 1, paddingTop: 14, paddingHorizontal: 18, paddingBottom: 14 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: IS_TV ? 22 : 12 },
  brand: { fontSize: IS_TV ? 24 : 19 },
  brandDpx: { color: G, fontWeight: '900', letterSpacing: 1 },
  brandPlayer: { color: COLORS.text, fontWeight: '300', letterSpacing: 3 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  chip: { fontSize: 11, fontWeight: '700', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 20, letterSpacing: 0.4, borderWidth: 1, overflow: 'hidden' },
  chipActive: { color: COLORS.green, backgroundColor: 'rgba(46,204,113,.15)', borderColor: 'rgba(46,204,113,.3)' },
  chipTrial: { color: G, backgroundColor: 'rgba(255,192,31,.12)', borderColor: 'rgba(255,192,31,.3)' },
  chipExpired: { color: COLORS.red, backgroundColor: 'rgba(240,82,75,.12)', borderColor: 'rgba(240,82,75,.3)' },
  clock: { fontSize: 13, color: COLORS.muted, fontFamily: 'monospace', letterSpacing: 1 },

  gridRow: { flex: 1, flexDirection: 'row', gap: IS_TV ? 18 : 12 },
  rightCol: { flex: 2, gap: IS_TV ? 18 : 12 },
  tileRow: { flex: 1, flexDirection: 'row', gap: IS_TV ? 18 : 12 },
  // Matches Tizen's `.hub-tile` exactly: near-invisible fill/border until
  // focused, no gradient wash, no glow — see the Tile component comment.
  tileWrap: {
    flex: 1, backgroundColor: 'rgba(255,255,255,0.035)', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.07)', borderRadius: IS_TV ? 22 : 16,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, overflow: 'hidden',
  },
  // Matches Tizen's `.hub-tile.focused`: flat gold wash + solid gold border.
  tileWrapFocused: {
    backgroundColor: 'rgba(255,184,0,0.1)', borderColor: G,
  },
  // Windows' .hub-grid is `1.45fr 1fr 1fr`, i.e. the Live TV hero against the
  // two right-hand columns (which live in rightCol at flex 2 here).
  tileWrapBig: { flex: 1.45 },
  iconWrap: { marginBottom: IS_TV ? 16 : 8 },
  tileName: { color: TILE_DIM, fontWeight: '700', fontSize: IS_TV ? 17 : 13.5, letterSpacing: 2, textTransform: 'uppercase' },
  tileNameFocused: { color: G },
  tileNameBig: { fontSize: IS_TV ? 30 : 22, letterSpacing: 5 },

  right: {
    width: IS_TV ? 280 : 240, alignItems: 'center', justifyContent: 'center', gap: IS_TV ? 24 : 18, paddingHorizontal: 18,
    borderLeftWidth: 1, borderLeftColor: 'rgba(255,255,255,0.06)', overflow: 'hidden',
  },
  // Windows .hub-right::after — 2px gold seam inset 18% from top and bottom.
  goldSeam: { position: 'absolute', left: 0, top: '18%', bottom: '18%', width: 2, opacity: 0.7 },
  rightLogo: { alignItems: 'center' },
  rlPlayer: { color: 'rgba(255,255,255,0.85)', fontWeight: '300', fontSize: IS_TV ? 16 : 14, letterSpacing: 7, marginTop: 2 },
  riInfo: { alignSelf: 'stretch', alignItems: 'center', paddingVertical: IS_TV ? 16 : 12, paddingHorizontal: 14, borderRadius: 14, backgroundColor: 'rgba(255,255,255,.03)', borderWidth: 1, borderColor: 'rgba(255,192,31,.12)' },
  riLabel: { fontSize: IS_TV ? 10.5 : 9, letterSpacing: 1.8, textTransform: 'uppercase', color: COLORS.muted },
  riValue: { fontSize: IS_TV ? 19 : 16, fontWeight: '800', color: COLORS.text, marginTop: 5 },
  riRows: { alignSelf: 'stretch', marginTop: 12, gap: IS_TV ? 8 : 6 },
  riRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    paddingTop: IS_TV ? 8 : 6, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.06)',
  },
  // Both sides get flexShrink + a flexBasis so a long translated label
  // (German/Arabic run noticeably longer than English) truncates with an
  // ellipsis instead of squeezing the value column to zero width.
  riRowLabel: { fontSize: IS_TV ? 11 : 9.5, color: COLORS.muted, letterSpacing: 0.4, flexShrink: 1, flexBasis: '50%' },
  riRowVal: { fontSize: IS_TV ? 12.5 : 11, color: COLORS.text, fontWeight: '700', flexShrink: 1, flexBasis: '40%', textAlign: 'right' },
  riBtns: { flexDirection: 'row', gap: IS_TV ? 14 : 10 },
  // Windows' .hub-rbtn: a chunky icon-over-label button (18/26 padding,
  // min-width 100). Sized up here for a 10-foot view.
  rbtn: {
    alignItems: 'center', justifyContent: 'center', gap: IS_TV ? 7 : 5, backgroundColor: 'rgba(255,255,255,.05)',
    borderWidth: 1.5, borderColor: COLORS.border, borderRadius: 14,
    paddingVertical: IS_TV ? 14 : 10, paddingHorizontal: IS_TV ? 20 : 14, minWidth: IS_TV ? 100 : 82,
  },
  rbtnText: { color: 'rgba(255,255,255,.7)', fontSize: IS_TV ? 11.5 : 10, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase' },
  version: { position: 'absolute', bottom: 10, right: 12, fontSize: 9, color: 'rgba(255,255,255,.25)', fontFamily: 'monospace', letterSpacing: 1 },

  // ── Expired-playlist popup (same recipe as PlaylistsScreen) ──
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
