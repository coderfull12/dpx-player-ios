import React, { useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import TVFocusable from './TVFocusable';
import { COLORS } from '../config';

/**
 * The close button used on every modal/panel (track panel, subtitle style
 * panel, catch-up card, channel list, fullscreen player). Focus is shown by
 * the glyph itself switching white → gold — no box outline
 * (focusBorder={false}), by request: just the X changing color reads clean
 * without a frame around it. Tracks focus locally since TVFocusable has no
 * render-prop for it. Ionicons instead of the old plain "✕" text glyph —
 * a real vector icon renders identically sharp on every box instead of
 * varying with whatever emoji font the device happens to ship.
 */
export default function CloseX({ onPress, style, size = 16, hasTVPreferredFocus }) {
  const [focused, setFocused] = useState(false);
  return (
    <TVFocusable
      onPress={onPress}
      style={style}
      focusBorder={false}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <Ionicons name="close" size={size + 4} color={focused ? COLORS.gold : '#fff'} />
    </TVFocusable>
  );
}
