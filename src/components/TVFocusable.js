import React, { useCallback, useRef, useState } from 'react';
import { Pressable, Animated } from 'react-native';
import { IS_TV } from '../tv';
import { COLORS } from '../config';

/**
 * Wraps any pressable UI element (tile, chip, row, button) with a consistent
 * D-pad focus treatment on TV builds — a gold focus border + slight scale-up,
 * matching the rest of the app's gold-accent language. On phone builds this
 * renders as a plain Pressable with zero behavior change (IS_TV is false).
 *
 * Android TV already makes plain Touchables D-pad-navigable automatically
 * (that's why basic nav "just worked"), but the default focus ring is a thin
 * system outline with no visual identity — this gives every screen the same
 * intentional highlight instead of relying on that.
 *
 * IMPORTANT — this is ONE element, not a wrapper around an inner button. An
 * earlier version nested an inner Pressable inside an outer Animated.View and
 * put `style` on both: that painted every background twice (turning dark
 * translucent surfaces flat/bright) and, because the inner was absolutely
 * positioned, it left the outer with no in-flow child — so anything without an
 * explicit height or flex collapsed and its text disappeared. Keeping it to a
 * single animated Pressable means `style` applies exactly once, sizing and
 * child layout both behave normally, and there's one less view per item in
 * lists that render hundreds of them.
 *
 * Usage: replace TouchableOpacity with <TVFocusable style={...} onPress={...}>
 * children stay the same. `focusStyle` lets a caller add extra styles only
 * while focused (e.g. a tinted background on the player's seek row).
 */
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export default function TVFocusable({
  style, focusStyle, activeOpacity = 0.85, hasTVPreferredFocus, onPress, onFocus, onBlur, children, innerRef,
  // Rows that already span (near-)the full width of a narrow container — list
  // rows in modals/side panels — have almost no side margin to absorb the
  // usual 5% scale-up: it pushes their left/right edges (and rounded corners)
  // straight past the parent's clip bounds, leaving only a top/bottom sliver
  // visible. Pass focusScale={1} for any row like that; the border/background
  // color change alone still reads clearly as "focused" without it.
  focusScale = 1.05,
  // Some elements (CloseX) convey focus entirely through their own content
  // color change and shouldn't also get the gold box outline every other
  // focusable gets — pass focusBorder={false} to skip it.
  focusBorder = true,
  ...rest
}) {
  const [focused, setFocused] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const handleFocus = useCallback((e) => {
    setFocused(true);
    Animated.spring(scale, { toValue: focusScale, useNativeDriver: true, friction: 9, tension: 90 }).start();
    onFocus?.(e);
  }, [onFocus, scale, focusScale]);

  const handleBlur = useCallback((e) => {
    setFocused(false);
    Animated.spring(scale, { toValue: 1, useNativeDriver: true, friction: 9, tension: 90 }).start();
    onBlur?.(e);
  }, [onBlur, scale]);

  if (!IS_TV) {
    return (
      <Pressable
        ref={innerRef}
        style={({ pressed }) => [style, pressed && { opacity: activeOpacity }]}
        onPress={onPress}
        onFocus={onFocus}
        onBlur={onBlur}
        {...rest}
      >
        {children}
      </Pressable>
    );
  }

  return (
    <AnimatedPressable
      ref={innerRef}
      style={[
        // Reserved FIRST so `style` still wins: elements that already declare a
        // border keep their own width/color, and ones that don't get a 2px
        // transparent placeholder. Either way the width never changes on focus —
        // only the color does — so focus never reflows the layout.
        focusBorder && styles.borderReserve,
        style,
        focused && focusBorder && styles.focusRing,
        focused && focusStyle,
        { transform: [{ scale }] },
      ]}
      onPress={onPress}
      onFocus={handleFocus}
      onBlur={handleBlur}
      hasTVPreferredFocus={hasTVPreferredFocus}
      // Android draws its own default focus/ripple highlight on top of any
      // focusable Pressable when it gains D-pad focus — a separate native
      // paint layer that ignores our borderRadius entirely, so any rounded
      // card looked like a plain square while focused (confirmed on an
      // Android TV emulator; never showed up on phone since touch never
      // triggers "focused", only "pressed"). Explicitly transparent kills
      // that native drawable so only OUR focus styling (focusRing above)
      // ever paints.
      android_ripple={{ color: 'transparent' }}
      {...rest}
    >
      {children}
    </AnimatedPressable>
  );
}

const styles = {
  borderReserve: { borderWidth: 2, borderColor: 'transparent' },
  // A plain colored border — no shadow/elevation. Android re-rasterizes
  // elevation shadows every frame, which visibly janks the focus animation on
  // low-power TV boxes; the gold border alone reads clearly from across a room.
  focusRing: { borderColor: COLORS.gold },
};
