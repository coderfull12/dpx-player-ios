const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Adds Android TV / Google TV / Fire TV discoverability to the SAME APK used
 * for phones — one universal build, not two. This is a hand-written
 * replacement for @react-native-tvos/config-tv's manifest step: that plugin
 * also strips MainActivity's android:screenOrientation (correct for a TV-only
 * build, since TVs have no orientation concept), but this app ships ONE binary
 * for both phones and TV (Platform.isTV is a runtime check — see src/tv.js —
 * not a build-time one), so removing the phone's landscape lock would let it
 * rotate into portrait and break the UI. This plugin does everything else
 * config-tv would (leanback launcher entry, TV banner, optional touchscreen)
 * while leaving orientation untouched.
 *
 * IMPORTANT — this plugin must run AFTER "@react-native-tvos/config-tv" in
 * app.json's plugins array (config plugins run in listed order). config-tv's
 * own Android manifest step strips android:screenOrientation unconditionally
 * whenever EXPO_TV=1, same as this plugin was written to avoid — being listed
 * first didn't protect anything, config-tv ran later and won. Discovered when
 * a TV-flavored build was sideloaded onto a phone for testing and it sat in
 * portrait instead of forcing landscape. Forcing the value back here
 * (explicitly, not just "leaving it alone") is what makes this authoritative
 * regardless of plugin order — belt-and-suspenders with the reorder.
 *
 * `bannerPath` — path (relative to project root) to a 320x180 banner image.
 */
function withAndroidTVSupport(config, { bannerPath } = {}) {
  // 1) Copy the banner into every drawable density folder.
  if (bannerPath) {
    config = withDangerousMod(config, [
      'android',
      async (config) => {
        const resolvedBanner = path.join(config.modRequest.projectRoot, bannerPath);
        const densities = ['drawable', 'drawable-hdpi', 'drawable-mdpi', 'drawable-xhdpi', 'drawable-xxhdpi', 'drawable-xxxhdpi'];
        for (const dir of densities) {
          const dest = path.join(config.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', dir);
          fs.mkdirSync(dest, { recursive: true });
          fs.copyFileSync(resolvedBanner, path.join(dest, 'tv_banner.png'));
        }
        return config;
      },
    ]);
  }

  // 2) Manifest additions — leanback launcher category, banner attribute,
  //    optional touchscreen/leanback feature flags. Orientation is never touched.
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults;
    const mainActivity = AndroidConfig.Manifest.getMainActivity(manifest);

    if (mainActivity) {
      const intentFilters = mainActivity['intent-filter'] || [];
      const mainIntent = intentFilters.find((f) =>
        (f.action || []).some((a) => a.$['android:name'] === 'android.intent.action.MAIN')
      );
      if (mainIntent) {
        const categories = mainIntent.category || [];
        const hasLeanback = categories.some((c) => c.$['android:name'] === 'android.intent.category.LEANBACK_LAUNCHER');
        if (!hasLeanback) {
          categories.push({ $: { 'android:name': 'android.intent.category.LEANBACK_LAUNCHER' } });
          mainIntent.category = categories;
        }
      }
    }

    // Force it back regardless of what ran before this (see file header) —
    // must match app.json's top-level "orientation": "landscape".
    if (mainActivity) mainActivity.$['android:screenOrientation'] = 'landscape';

    const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    if (bannerPath) mainApplication.$['android:banner'] = '@drawable/tv_banner';

    if (!Array.isArray(manifest.manifest['uses-feature'])) manifest.manifest['uses-feature'] = [];
    const features = manifest.manifest['uses-feature'];
    const addFeatureIfMissing = (name) => {
      if (!features.some((f) => f.$['android:name'] === name)) {
        features.push({ $: { 'android:name': name, 'android:required': 'false' } });
      }
    };
    addFeatureIfMissing('android.hardware.touchscreen');
    addFeatureIfMissing('android.software.leanback');

    return config;
  });
}

module.exports = withAndroidTVSupport;
