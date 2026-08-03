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
 * CONFIRMED BUG (attempt 1): appending the phase to the end of the target's
 * build phases array is NOT enough to guarantee it runs after "Embed
 * Frameworks" — modern Xcode's build system schedules script phases with no
 * declared inputs/outputs based on its own dependency analysis, not array
 * position, and reordered this one to run too early (the framework genuinely
 * wasn't there yet: "TVVLCKit binary not found", confirmed in a real build
 * log).
 *
 * CONFIRMED BUG (attempt 2): tried fixing that by declaring `inputPaths` —
 * the standard fix for this exact class of problem — but the `xcode` npm
 * package's build-phase writer doesn't serialize that array correctly, and
 * CocoaPods' Ruby-side project parser then rejected the whole .pbxproj as
 * malformed ("Array missing ',' in between objects"), confirmed in a real
 * build log. Root cause appears to be in the `xcode` package itself, not
 * fixable by changing what we pass it.
 *
 * Fix: `alwaysOutOfDate = 1` on the raw build-phase object — the pbxproj
 * equivalent of unchecking "Based on dependency analysis" in Xcode's own
 * Build Phases UI. This is the OTHER Apple-supported way to force a script
 * phase to always run in its declared position rather than being reordered,
 * and needs no array field at all, sidestepping the writer bug entirely.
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
    const { buildPhase } = proj.addBuildPhase([], 'PBXShellScriptBuildPhase', 'Strip TVVLCKit Bitcode', target, {
      shellPath: '/bin/sh',
      shellScript:
        'FRAMEWORK="${TARGET_BUILD_DIR}/${FRAMEWORKS_FOLDER_PATH}/TVVLCKit.framework/TVVLCKit"\n' +
        'if [ -f "$FRAMEWORK" ]; then\n' +
        '  echo "Stripping bitcode from TVVLCKit"\n' +
        '  xcrun bitcode_strip -r "$FRAMEWORK" -o "$FRAMEWORK"\n' +
        'else\n' +
        '  echo "TVVLCKit binary not found at $FRAMEWORK — nothing to strip"\n' +
        'fi\n',
    });
    // Force this to run in its declared array position (after Embed
    // Frameworks) instead of being reordered by dependency-analysis
    // scheduling — see the bug notes above.
    buildPhase.alwaysOutOfDate = 1;
    return config;
  });
}

module.exports = withStripTVVLCKitBitcode;
