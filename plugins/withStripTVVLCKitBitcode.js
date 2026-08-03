const { withXcodeProject } = require('expo/config-plugins');

/**
 * tvOS-only. TVVLCKit.framework (the tvOS build of VLC, pulled in via
 * react-native-vlc-media-player's podspec — see its `s.tvos.dependency
 * 'TVVLCKit'` line) still embeds bitcode, a feature Apple has fully removed
 * from Xcode's toolchain. Apple's App Store validation doesn't just ignore
 * leftover bitcode any more — as of the current review pipeline it actively
 * rejects it (ITMS-90482 "Invalid Executable ... contains bitcode",
 * ITMS-90202 "Invalid Binary ... contains invalid Load Commands"), which
 * blocked the very first tvOS submission outright. There is no newer
 * TVVLCKit release that drops bitcode — the CocoaPod hasn't been updated to
 * match Apple's removal — so the framework has to be fixed post-build
 * instead of upstream.
 *
 * This adds an Xcode "Run Script" build phase that strips the bitcode
 * segment from TVVLCKit's binary right after it's embedded into the app
 * bundle, using Apple's own `bitcode_strip` tool.
 *
 * CONFIRMED BUG (first attempt): appending the phase to the end of the
 * target's build phases array is NOT enough to guarantee it runs after
 * "Embed Frameworks" — modern Xcode's build system schedules script phases
 * with no declared inputs/outputs based on its own dependency analysis, not
 * array position, and reordered this one to run too early (the framework
 * genuinely wasn't there yet: "TVVLCKit binary not found", confirmed in a
 * real build log). Declaring the framework path as `inputPaths` is the
 * standard, Apple-sanctioned fix — it gives Xcode's dependency graph an
 * explicit reason to run this only once that file exists, which "Embed
 * Frameworks" is what actually produces.
 *
 * Scoped to tvOS only via EXPO_TV, same signal `@react-native-tvos/config-tv`
 * itself uses — on a phone build this framework is never embedded at all
 * (MobileVLCKit ships there instead), so the script would be a silent no-op
 * regardless, but gating it here keeps the phone/tablet Xcode project
 * completely untouched rather than relying on that no-op.
 */
function withStripTVVLCKitBitcode(config) {
  if (process.env.EXPO_TV !== '1' && process.env.EXPO_TV !== 'true') return config;

  return withXcodeProject(config, (config) => {
    const proj = config.modResults;
    const target = proj.getFirstTarget().uuid;
    const frameworkPath = '$(TARGET_BUILD_DIR)/$(FRAMEWORKS_FOLDER_PATH)/TVVLCKit.framework/TVVLCKit';
    proj.addBuildPhase([], 'PBXShellScriptBuildPhase', 'Strip TVVLCKit Bitcode', target, {
      shellPath: '/bin/sh',
      inputPaths: [frameworkPath],
      shellScript:
        'FRAMEWORK="${TARGET_BUILD_DIR}/${FRAMEWORKS_FOLDER_PATH}/TVVLCKit.framework/TVVLCKit"\n' +
        'if [ -f "$FRAMEWORK" ]; then\n' +
        '  echo "Stripping bitcode from TVVLCKit"\n' +
        '  xcrun bitcode_strip -r "$FRAMEWORK" -o "$FRAMEWORK"\n' +
        'else\n' +
        '  echo "TVVLCKit binary not found at $FRAMEWORK — nothing to strip"\n' +
        'fi\n',
    });
    return config;
  });
}

module.exports = withStripTVVLCKitBitcode;
