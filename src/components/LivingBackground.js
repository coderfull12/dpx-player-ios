import React from 'react';
import { View, StyleSheet, useWindowDimensions } from 'react-native';
import Svg, { Defs, Pattern, Rect, Line, Circle, RadialGradient, Stop, Ellipse } from 'react-native-svg';

/**
 * Ambient "living background" — a port of the Windows app's `.living-bg`
 * (dpx-player-windows/src/renderer/css/app.css). Layer order matches the CSS:
 * base colour, the two wide tint ellipses, the gold grid, the starfield, then
 * the two aurora blobs.
 *
 * IMPORTANT — every dimension here must be a NUMBER, never a percentage. An
 * earlier version used `<Svg width="100%" height="100%">` with percentage
 * geometry (`cx="15%" rx="70%"`). With no viewBox and a percentage-sized root,
 * react-native-svg has no numeric coordinate system to resolve those against,
 * so it renders NOTHING — silently, with no warning. The screen just showed the
 * View's flat base colour and the whole texture was invisible on device. Taking
 * the real pixel size from useWindowDimensions and doing the arithmetic here
 * keeps every coordinate numeric, which is the same thing that makes the icon
 * SVGs (`width={s} viewBox="0 0 80 80"`) reliable.
 *
 * Values follow the CSS:
 *   base            #060a12
 *   grid            1px gold lines every 64
 *   starfield       two sparse layers — 180 tile, 260 tile
 *   tint ellipses   blue at 15% 12% (70% x 55%), gold at 88% 82% (60% x 50%)
 *   aurora blobs    gold top-left, blue bottom-right
 * The CSS drifts these slowly; that's skipped because animating a full-screen
 * SVG per frame is what a TV box's GPU can't afford. The composition is static.
 *
 * Do NOT add renderToHardwareTextureAndroid to the wrapper: promoting a view
 * containing react-native-svg to a hardware texture layer also makes it render
 * blank on Android. That was tried, and cost the entire background.
 *
 * `dim` knocks the texture back on Browse, matching `.browse-bg { opacity:.55 }`.
 *
 * HOW `dim` IS APPLIED, AND WHY IT MATTERS: by multiplying each decorative
 * layer's own alpha by DIM_FACTOR — NOT by putting `opacity: 0.55` on the
 * wrapping View. A View with opacity < 1 that has children forces Android to
 * render that whole subtree into an offscreen buffer (saveLayer) and then
 * composite it. Doing that to a full-screen SVG, underneath a list whose rows
 * are themselves translucent, made scrolling on Browse noticeably laggy even
 * on a fast phone — while Hub (which renders this same component WITHOUT
 * `dim`) stayed smooth. Baking the factor into the colours produces the same
 * picture with no extra compositing layer at all. The base fill deliberately
 * stays fully opaque: it's the backdrop, not part of the texture being
 * knocked back.
 */
const DIM_FACTOR = 0.55;

function LivingBackground({ dim }) {
  const { width, height } = useWindowDimensions();
  const k = dim ? DIM_FACTOR : 1;

  return (
    <View style={styles.base} pointerEvents="none">
      <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
        <Defs>
          <Pattern id="grid" width="64" height="64" patternUnits="userSpaceOnUse">
            <Line x1="0" y1="0" x2="64" y2="0" stroke={`rgba(255,192,31,${0.09 * k})`} strokeWidth="1" />
            <Line x1="0" y1="0" x2="0" y2="64" stroke={`rgba(255,192,31,${0.09 * k})`} strokeWidth="1" />
          </Pattern>
          <Pattern id="starsNear" width="180" height="180" patternUnits="userSpaceOnUse">
            <Circle cx="34" cy="52" r="0.9" fill={`rgba(255,255,255,${0.9 * k})`} />
          </Pattern>
          <Pattern id="starsFar" width="260" height="260" patternUnits="userSpaceOnUse">
            <Circle cx="158" cy="196" r="0.8" fill={`rgba(255,255,255,${0.55 * k})`} />
          </Pattern>

          <RadialGradient id="tintBlue" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#2F80E0" stopOpacity={0.10 * k} />
            <Stop offset="0.6" stopColor="#2F80E0" stopOpacity={0.02 * k} />
            <Stop offset="1" stopColor="#2F80E0" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="tintGold" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#FFC01F" stopOpacity={0.09 * k} />
            <Stop offset="0.6" stopColor="#FFC01F" stopOpacity={0.02 * k} />
            <Stop offset="1" stopColor="#FFC01F" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="auroraGold" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#FFC01F" stopOpacity={0.18 * k} />
            <Stop offset="0.65" stopColor="#FFC01F" stopOpacity={0.04 * k} />
            <Stop offset="1" stopColor="#FFC01F" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="auroraBlue" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#2F80E0" stopOpacity={0.15 * k} />
            <Stop offset="0.65" stopColor="#2F80E0" stopOpacity={0.03 * k} />
            <Stop offset="1" stopColor="#2F80E0" stopOpacity="0" />
          </RadialGradient>
        </Defs>

        <Rect x={0} y={0} width={width} height={height} fill="#060a12" />

        {/* Wide tint washes — the last two background-image layers in the CSS */}
        <Ellipse cx={width * 0.15} cy={height * 0.12} rx={width * 0.70} ry={height * 0.55} fill="url(#tintBlue)" />
        <Ellipse cx={width * 0.88} cy={height * 0.82} rx={width * 0.60} ry={height * 0.50} fill="url(#tintGold)" />

        {/* Gold grid, then the starfield over it */}
        <Rect x={0} y={0} width={width} height={height} fill="url(#grid)" />
        <Rect x={0} y={0} width={width} height={height} fill="url(#starsNear)" />
        <Rect x={0} y={0} width={width} height={height} fill="url(#starsFar)" />

        {/* Aurora blobs — .living-bg::before / ::after plus the hub-left drift
            glow, which together make the warm top-left corner. */}
        <Ellipse cx={width * 0.09} cy={height * 0.06} rx={width * 0.34} ry={height * 0.44} fill="url(#auroraGold)" />
        <Ellipse cx={width * 0.82} cy={height * 0.97} rx={width * 0.28} ry={height * 0.38} fill="url(#auroraBlue)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  base: { ...StyleSheet.absoluteFillObject, backgroundColor: '#060a12' },
});

export default React.memo(LivingBackground);
