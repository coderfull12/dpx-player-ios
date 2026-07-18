import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import useTVEventHandler from 'react-native/Libraries/Components/TV/useTVEventHandler';

/**
 * True on Android TV / Google TV / Fire TV builds (built with EXPO_TV=1).
 * False on regular phone builds — every TV-only behavior in the app gates on
 * this so nothing here can affect the phone experience.
 */
export const IS_TV = Platform.isTV === true;

/**
 * Android delivers every physical remote press as TWO events — key-DOWN
 * (eventKeyAction 0, repeated automatically while the button is held) and
 * key-UP (1). Reacting to both was the root of the "player pauses by itself"
 * bug: a single OK press ran togglePlay twice. Directional actions want the
 * DOWN stream (that's what auto-repeats during a hold — it IS hold-to-seek);
 * one-shot actions (OK/play-pause, channel zap) want exactly one firing per
 * press, so they take only the UP edge. Platforms that don't report
 * eventKeyAction (iOS/tvOS) count as both, preserving old behavior there.
 */
function keyAction(evt) {
  const a = evt?.eventKeyAction;
  return {
    isDown: a == null || a === 0 || a === '0',
    isUp: a == null || a === 1 || a === '1',
  };
}

/**
 * D-pad seeking for the VOD player. The existing seek bar is a touch-drag
 * responder, which a remote's D-pad cannot drive at all (no "drag" gesture
 * exists on a remote) — this hook is the actual fix, not a style tweak.
 *
 * While the seek row is focused: LEFT/RIGHT nudge by `stepSec`, SELECT/
 * playPause toggles play/pause, LEFT/RIGHT HOLD (rewind/fastForward remote
 * buttons, if the remote has them) jumps by `bigStepSec`.
 *
 * `enabled` should be false whenever the seek bar isn't the focused element,
 * so arrow keys don't hijack navigation between other focused controls.
 */
/**
 * Channel zapping with the D-pad in the fullscreen LIVE player: DOWN = next
 * channel, UP = previous — the muscle memory every set-top box trains.
 *
 * `enabled` must be false while the on-screen controls are up, otherwise this
 * would swallow UP/DOWN and the remote could never move focus between the
 * control buttons. So: controls hidden (the normal watching state) = zapping,
 * controls visible = normal focus navigation via the prev/next buttons.
 */
export function useTVChannelZap({ enabled, onPrev, onNext }) {
  const handler = useRef({ enabled, onPrev, onNext });
  handler.current = { enabled, onPrev, onNext };

  useTVEventHandler((evt) => {
    const h = handler.current;
    if (!IS_TV || !h.enabled) return;
    // UP-edge only: one zap per press. Acting on the down stream both
    // double-zapped every press (down+up) and machine-gunned channel changes
    // when the button was held.
    if (!keyAction(evt).isUp) return;
    switch (evt?.eventType) {
      case 'up': h.onPrev(); break;
      case 'down': h.onNext(); break;
      default: break;
    }
  });
}

/**
 * Fires `onSelect` when the remote's SELECT/OK/center button is pressed —
 * used by the fullscreen Live TV screen to open the channel list directly
 * while just watching (no visible button to aim the D-pad at first).
 *
 * `enabled` must be false whenever some other on-screen control could
 * legitimately receive the same SELECT press (a focused button, a list row),
 * otherwise this would double-fire alongside that control's own onPress.
 */
export function useTVSelect({ enabled, onSelect }) {
  const handler = useRef({ enabled, onSelect });
  handler.current = { enabled, onSelect };

  useTVEventHandler((evt) => {
    const h = handler.current;
    if (!IS_TV || !h.enabled) return;
    if (evt?.eventType === 'select' && keyAction(evt).isUp) h.onSelect();
  });
}

/**
 * Wakes hidden player controls: while `enabled`, ANY remote key press
 * (D-pad, OK, media keys) fires `onWake` and does nothing else. Without
 * this, once the VOD player's controls auto-hid every press looked dead —
 * the focusable controls had unmounted, so there was nothing left on screen
 * for the D-pad to act on, and OK could even hit a stale handler and
 * pause playback invisibly. First press = controls back, that's all.
 */
export function useTVWake({ enabled, onWake }) {
  const handler = useRef({ enabled, onWake });
  handler.current = { enabled, onWake };

  useTVEventHandler((evt) => {
    const h = handler.current;
    if (!IS_TV || !h.enabled) return;
    // UP edge: one wake per press, and the down-edge of the same press
    // (already consumed while hidden) can't re-trigger anything on the
    // freshly-mounted controls.
    if (!keyAction(evt).isUp) return;
    switch (evt?.eventType) {
      case 'up': case 'down': case 'left': case 'right':
      case 'select': case 'playPause': case 'rewind': case 'fastForward':
        h.onWake();
        break;
      default: break;
    }
  });
}

/**
 * Dedicated MEDIA keys only (rewind / fast-forward / play-pause buttons that
 * some remotes have). Deliberately does NOT touch left/right/select anymore:
 * VOD seeking is now done with real focusable ⏪/⏩ buttons (native D-pad
 * focus + OK press — the one mechanism proven to work on every box), because
 * the previous event-based left/right seeking depended on TVEventHandler key
 * events that some Android TV devices simply never deliver. Media keys don't
 * conflict with focus navigation, so they can stay armed the whole time as a
 * bonus for remotes that have them.
 */
export function useTVMediaKeys({ enabled, onSeekBy, onTogglePlay, bigStepSec = 30 }) {
  const handler = useRef({ enabled, onSeekBy, onTogglePlay, bigStepSec });
  handler.current = { enabled, onSeekBy, onTogglePlay, bigStepSec };

  useTVEventHandler((evt) => {
    const h = handler.current;
    if (!IS_TV || !h.enabled) return;
    const { isDown, isUp } = keyAction(evt);
    switch (evt?.eventType) {
      // DOWN stream auto-repeats while held — hold-to-seek on these keys.
      case 'rewind': if (isDown) h.onSeekBy(-h.bigStepSec); break;
      case 'fastForward': if (isDown) h.onSeekBy(h.bigStepSec); break;
      // UP edge only: exactly one toggle per press.
      case 'playPause': if (isUp) h.onTogglePlay(); break;
      default: break;
    }
  });
}
