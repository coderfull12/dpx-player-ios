import React, { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { View, Text, StyleSheet, Platform, PermissionsAndroid } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';
import { activateKeepAwakeAsync } from 'expo-keep-awake';
import TVFocusable from './src/components/TVFocusable';
import BootSplash from './src/components/BootSplash';
import ErrorBoundary from './src/components/ErrorBoundary';
import DiagLogViewer from './src/components/DiagLogViewer';
import { loadPersistedLog, logEvent } from './src/utils/diagLog';
import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import { COLORS } from './src/config';
import { IS_TV } from './src/tv';
import { I18nProvider, useI18n } from './src/i18n';
import { PinProvider } from './src/context/PinContext';
import { getSubtitleStyle } from './src/subtitleStyle';
import { AdultUnlockProvider } from './src/context/AdultUnlockContext';
import { DeviceProvider, useDevice } from './src/context/DeviceContext';
import { BrowseProvider } from './src/context/BrowseContext';
import { PlaybackProvider } from './src/context/PlaybackContext';

import LockedScreen from './src/screens/LockedScreen';
import PlaylistsScreen from './src/screens/PlaylistsScreen';
import HubScreen from './src/screens/HubScreen';
import BrowseScreen from './src/screens/BrowseScreen';
import LivePlayerScreen from './src/screens/LivePlayerScreen';
import SeriesDetailScreen from './src/screens/SeriesDetailScreen';
import MovieDetailScreen from './src/screens/MovieDetailScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import PlayerScreen from './src/screens/PlayerScreen';
import RecordingsScreen from './src/screens/RecordingsScreen';

const Stack = createNativeStackNavigator();

// Keep the NATIVE splash (app.json's expo-splash-screen config — DPX logo on
// black) on screen through the whole device-bootstrap check, instead of the
// default behavior of auto-hiding it the instant the first JS frame draws
// and handing off to a SEPARATE "Connecting to DPX…" screen underneath. That
// second screen was a redundant extra loading step on both phone and TV —
// one native splash covering the entire wait is what's wanted instead.
// Errors here are swallowed on purpose: on some devices the splash has
// already auto-hidden by the time this runs, and that's fine — hideAsync()
// below is a no-op in that case, not a crash.
SplashScreen.preventAutoHideAsync().catch(() => {});

const navTheme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: COLORS.bg, card: COLORS.bg, text: COLORS.text, border: COLORS.border, primary: COLORS.gold },
};

function AppStack() {
  return (
    // TV boxes have weak GPUs: the stack's slide/fade screen transitions are
    // exactly the frames that stutter when a new screen mounts heavy content
    // (channel lists, poster grids) at the same time. Cutting the animation on
    // TV makes every page change feel instant instead of janky — phones keep
    // the normal transition, where the GPU can afford it.
    <Stack.Navigator screenOptions={{ headerShown: false, animation: IS_TV ? 'none' : 'default' }}>
      <Stack.Screen name="Playlists" component={PlaylistsScreen} />
      <Stack.Screen name="Hub" component={HubScreen} />
      <Stack.Screen name="Browse" component={BrowseScreen} />
      <Stack.Screen name="LivePlayer" component={LivePlayerScreen} options={{ presentation: 'fullScreenModal' }} />
      <Stack.Screen name="SeriesDetail" component={SeriesDetailScreen} />
      <Stack.Screen name="MovieDetail" component={MovieDetailScreen} />
      <Stack.Screen name="Settings" component={SettingsScreen} />
      <Stack.Screen name="Recordings" component={RecordingsScreen} />
      <Stack.Screen name="Player" component={PlayerScreen} options={{ presentation: 'fullScreenModal' }} />
    </Stack.Navigator>
  );
}

function RootGate() {
  const { loading, error, status, bootstrap } = useDevice();
  const { t } = useI18n();

  // Native splash (app.json's expo-splash-screen — just the DPX logo image,
  // unavoidable for the very first native-startup instant before JS runs at
  // all) hides as soon as this first frame draws, handing off to BootSplash
  // below. BootSplash then stays up for the WHOLE bootstrap check — this is
  // the one JS loading screen the user sees, ported from the Windows app's
  // #screen-loading, all the way through to Hub. Previously this returned
  // null here (relying on the native splash alone) and PlaylistsScreen had
  // its own separate-looking "opening" screen — two different screens back
  // to back. Now both moments render the exact same <BootSplash />.
  useEffect(() => { SplashScreen.hideAsync().catch(() => {}); }, []);

  if (loading) return <BootSplash />;
  if (error) {
    return (
      <View style={styles.errWrap}>
        <Text style={styles.errGlyph}>⚠</Text>
        <Text style={styles.errTitle}>{t('cantReach')}</Text>
        <Text style={styles.errMsg}>{error}</Text>
        <TVFocusable style={styles.retryBtn} onPress={bootstrap} hasTVPreferredFocus>
          <Text style={styles.retryText}>{t('tryAgain')}</Text>
        </TVFocusable>
      </View>
    );
  }
  if (status === 'active' || status === 'trial') {
    return (
      <BrowseProvider>
        <PlaybackProvider>
          <AdultUnlockProvider>
            <AppStack />
          </AdultUnlockProvider>
        </PlaybackProvider>
      </BrowseProvider>
    );
  }
  return <LockedScreen />;
}

/**
 * Catches JS errors thrown OUTSIDE React's render (async callbacks, event
 * handlers, timers) — ErrorBoundary below only sees render-time errors, so
 * neither one alone covers both cases. Shows the same DiagLogViewer report
 * a real user can screenshot, instead of relying on adb/Metro access nobody
 * outside the dev machine has.
 *
 * Deliberately still forwards to the previous handler in __DEV__ so Metro's
 * own redbox isn't silently swallowed during development; in production
 * (what testers actually run) this handler fully takes over instead of
 * letting the default fatal-error behavior kill the app.
 */
function GlobalErrorCatcher({ children }) {
  const [fatalError, setFatalError] = useState(null);

  useEffect(() => {
    const g = global.ErrorUtils;
    if (!g) return;
    const prevHandler = g.getGlobalHandler ? g.getGlobalHandler() : null;
    g.setGlobalHandler((error, isFatal) => {
      logEvent('crash', error?.message || String(error), {
        isFatal: !!isFatal,
        stack: (error?.stack || '').slice(0, 800),
      });
      setFatalError(error);
      if (__DEV__ && prevHandler) prevHandler(error, isFatal);
    });
    return () => { if (prevHandler) g.setGlobalHandler(prevHandler); };
  }, []);

  if (fatalError) {
    return <DiagLogViewer visible fatalError={fatalError} onClose={() => setFatalError(null)} />;
  }
  return children;
}

// Android only. expo-video's native recording/Gallery-save pipeline needs
// the "Files and media" runtime permission (READ_MEDIA_VIDEO on API 33+,
// READ_EXTERNAL_STORAGE on older devices) — declared in app.json but never
// actually requested anywhere, so on Android 6+ it just sat permanently
// denied unless a user manually found it in system Settings themselves.
// Confirmed as the real cause of the mini->fullscreen "blue screen" bug on
// at least one Android TV box: granting it by hand fixed the bug instantly,
// on a build that otherwise already had every other known mitigation for
// that race condition. Requested here, at app startup, so the OS prompt (or
// silent grant, on TV where prompts don't reliably render) happens on the
// Hub/loading screen — long before the user could ever reach fullscreen —
// instead of the app silently depending on a permission it never asked for.
async function requestMediaPermission() {
  if (Platform.OS !== 'android') return;
  try {
    const perm = Number(Platform.Version) >= 33
      ? PermissionsAndroid.PERMISSIONS.READ_MEDIA_VIDEO
      : PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE;
    if (!perm) return;
    const result = await PermissionsAndroid.request(perm);
    logEvent('app', 'Media permission requested', { result });
  } catch (e) {
    logEvent('app', 'Media permission request failed', { error: String(e) });
  }
}

export default function App() {
  // Android nav bar is hidden via the expo-navigation-bar config plugin
  // (app.json) instead of imperative calls here — setVisibilityAsync/
  // setBehaviorAsync were removed from the installed SDK version and calling
  // them crashed the app on launch.
  //
  // Prime the subtitle-style memory cache long before any player screen can
  // mount — players read it synchronously at first render (see
  // subtitleStyle.js for why learning it late forced a stream reload).
  useEffect(() => { getSubtitleStyle(); }, []);

  // TV boxes are plugged in and meant to be watched, not held — a phone's
  // battery-saving screen timeout has no place here. Without this, Android
  // TV's screensaver kicks in after its configured idle time (tester saw ~5
  // min) and can kill the app outright. Gated to IS_TV only; a phone should
  // keep its normal screen-timeout behavior.
  useEffect(() => { if (IS_TV) activateKeepAwakeAsync(); }, []);

  useEffect(() => {
    loadPersistedLog();
    logEvent('app', 'App started', { platform: IS_TV ? 'tv' : 'phone' });
    requestMediaPermission();
  }, []);

  return (
    <ErrorBoundary>
      <GlobalErrorCatcher>
        <I18nProvider>
          <PinProvider>
            <DeviceProvider>
              <NavigationContainer theme={navTheme}>
                <RootGate />
              </NavigationContainer>
              <StatusBar hidden />
            </DeviceProvider>
          </PinProvider>
        </I18nProvider>
      </GlobalErrorCatcher>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  errWrap: { flex: 1, backgroundColor: COLORS.bg, alignItems: 'center', justifyContent: 'center', padding: 28 },
  errGlyph: { fontSize: 42, marginBottom: 10 },
  errTitle: { color: COLORS.text, fontSize: 20, fontWeight: '800', marginBottom: 8 },
  errMsg: { color: COLORS.muted, fontSize: 14, textAlign: 'center', marginBottom: 22 },
  retryBtn: { backgroundColor: COLORS.gold, paddingVertical: 12, paddingHorizontal: 24, borderRadius: 12 },
  retryText: { color: '#201500', fontWeight: '800' },
});
