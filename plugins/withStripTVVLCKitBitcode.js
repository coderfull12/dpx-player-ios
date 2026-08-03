const { withDangerousMod } = require('expo/config-plugins');
const generateCode = require('@expo/config-plugins/build/utils/generateCode');
const path = require('path');
const fs = require('fs');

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
 * match Apple's removal — so the framework has to be fixed after `pod
 * install`, not upstream.
 *
 * TWO EARLIER ATTEMPTS at this used an Xcode "Run Script" build phase
 * (added via withXcodeProject) to strip it post-embed, and both failed:
 *   1) Appending the phase to the end of the build-phases array doesn't
 *      guarantee it runs after "Embed Frameworks" — modern Xcode's build
 *      system schedules script phases with no declared inputs/outputs by
 *      its own dependency analysis, not array position, and ran this one
 *      too early (confirmed in a real build log: "TVVLCKit binary not
 *      found" at the exact path Embed Frameworks was supposed to have
 *      already populated).
 *   2) Declaring `inputPaths` to fix that (the standard Apple-sanctioned
 *      fix for exactly this) exposed a bug in the `xcode` npm package's
 *      build-phase writer — it serialized the array incorrectly, and
 *      CocoaPods' Ruby-side project parser then rejected the whole
 *      .pbxproj as malformed ("Array missing ',' in between objects").
 *   3) `alwaysOutOfDate = 1` (the OTHER Apple mechanism, no array
 *      involved) avoided the parser bug but didn't fix the ordering either
 *      — the framework was still reported missing at the same point.
 *
 * This sidesteps the entire Xcode-scheduling category of problem: instead
 * of stripping bitcode from the framework AFTER Xcode embeds it into the
 * app (which requires winning a build-phase-ordering fight), this strips
 * it from the framework's binary INSIDE THE PODS CHECKOUT, via a Podfile
 * `post_install` hook — which runs once, right after `pod install`
 * finishes, entirely before Xcode's build even starts. Whatever Embed
 * Frameworks later copies is already clean; there is no "before/after" to
 * get wrong.
 *
 * Globs for the binary by name across the whole Pods sandbox rather than
 * hardcoding `Pods/TVVLCKit/TVVLCKit.framework/TVVLCKit`, since this
 * project doesn't vendor that path itself (it's pulled in by the VLC
 * pod's own podspec) and the exact nesting isn't something to guess at
 * without a real Pods checkout to check against.
 */
function withStripTVVLCKitBitcode(config) {
  if (process.env.EXPO_TV !== '1' && process.env.EXPO_TV !== 'true') return config;

  return withDangerousMod(config, [
    'ios',
    (config) => {
      const filePath = path.join(config.modRequest.platformProjectRoot, 'Podfile');
      const contents = fs.readFileSync(filePath, 'utf-8');

      const newCode = generateCode.mergeContents({
        tag: 'withStripTVVLCKitBitcode',
        src: contents,
        newSrc:
          '  # DPX: TVVLCKit still embeds bitcode, which Apple\'s App Store\n' +
          '  # validation now rejects outright (no upstream fix available — see\n' +
          '  # plugins/withStripTVVLCKitBitcode.js for the two build-phase-based\n' +
          '  # approaches that were tried and failed before this one). Stripped\n' +
          '  # here, once, right after pod install — before Xcode\'s build (and\n' +
          '  # its own build-phase scheduling) ever gets involved.\n' +
          '  Dir.glob(File.join(installer.sandbox.root, "**", "TVVLCKit")).each do |bin|\n' +
          '    next unless File.file?(bin)\n' +
          '    system("xcrun", "bitcode_strip", "-r", bin, "-o", bin)\n' +
          '    puts "DPX: stripped bitcode from #{bin}"\n' +
          '  end\n',
        anchor: /post_install do \|installer\|/i,
        offset: 1,
        comment: '  #',
      });

      fs.writeFileSync(filePath, newCode.contents);
      return config;
    },
  ]);
}

module.exports = withStripTVVLCKitBitcode;
