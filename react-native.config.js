// VLC is used on iOS only (see src/video/LiveVideoView.js IS_VLC). Android
// plays video via expo-video/ExoPlayer, but React Native's autolinker would
// otherwise still link this package's Android native module into the
// Android build purely because it exists in node_modules — which pulled in
// its minSdk 26 requirement onto the whole app. Excluding it here keeps
// Android's dependency tree (and minSdk) untouched by an iOS-only library.
module.exports = {
  dependencies: {
    'react-native-vlc-media-player': {
      platforms: {
        android: null,
      },
    },
  },
};
