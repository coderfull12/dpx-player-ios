import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, FlatList, Image, ActivityIndicator, StyleSheet, TextInput, ScrollView, Pressable, InteractionManager, findNodeHandle, BackHandler, useWindowDimensions } from 'react-native';
import { Commands as ViewCommands } from 'react-native/Libraries/Components/View/ViewNativeComponent';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { COLORS } from '../config';
import { useI18n } from '../i18n';
import { useBrowse } from '../context/BrowseContext';
import { usePlayback } from '../context/PlaybackContext';
import { useAdultUnlock } from '../context/AdultUnlockContext';
import LivingBackground from '../components/LivingBackground';
import TVFocusable from '../components/TVFocusable';
import CloseX from '../components/CloseX';
import LiveVideoView, { IS_VLC } from '../video/LiveVideoView';
import { IS_TV } from '../tv';
import * as Store from '../store';
import * as Xtream from '../xtream';
import { logEvent } from '../utils/diagLog';

const FAVS = '__favs__';
const RECENT = '__recent__';
const TABS = ['live', 'movies', 'series'];
// Fixed category-chip row height — see the catChip style comment. Must
// match exactly what CatChip actually renders (paddingVertical is gone from
// the style now that height is fixed, so this is the only place row size is
// controlled) and what the sidebar FlatList's getItemLayout uses below.
const CAT_CHIP_HEIGHT = 40;
const CAT_CHIP_GAP = 5;
// Fixed channel-row height — must match styles.row's height exactly and
// what the channel list FlatList's getItemLayout below uses (same reasoning
// as CAT_CHIP_HEIGHT above: one constant instead of two numbers that can
// silently drift apart).
const CHANNEL_ROW_HEIGHT = 36;
const CHANNEL_ROW_GAP = 5;
// Category chips and channel rows: COLORS.card (#13253c) at 40% opacity
// instead of a solid fill, so the ambient background's grid and starfield
// read through them. One constant because both lists must stay in step.
const LIST_TILE_BG = 'rgba(19,37,60,0.4)';

// Breathing room left above a row that gets scrolled into view, so it can
// never land flush against (and get visually clipped by) the list's top
// edge — the selected category's title and the playing channel's row were
// both landing half-cut that way. Passed as scrollToIndex's viewOffset,
// which shifts the final resting position down by this many pixels.
const LIST_EDGE_GAP = 12;

// Last category browsed on each tab, keyed by tab name. Deliberately at
// MODULE scope, not a useRef: navigating Hub → Browse pops this screen and
// pushes a brand-new one, so the component remounts and any ref inside it
// resets to its initial value — which is exactly why an in-component
// version of this remembered nothing across visits. Module scope lives as
// long as the JS bundle, so the memory survives the remount.
//
// Not cleared when the playlist changes; it doesn't need to be. Every read
// re-validates the remembered id against the CURRENT playlist's category
// list (see `rememberedValid`) and falls back to the first category if it
// isn't there, so a stale id from another playlist can't select anything
// that doesn't exist.
const lastCatByTab = {};

/**
 * List items are memoized so unrelated BrowseScreen re-renders — above all,
 * typing in the search box, which sets state on EVERY keystroke — don't force
 * every visible row to re-render. That churn was a major source of the sluggish
 * feel on a TV box's weak CPU.
 *
 * For the memo to actually hold, each item takes the raw `item` plus a handler
 * that is STABLE across renders (see the handler refs in BrowseScreen) and
 * calls it with that item itself. Passing `onPress={() => f(item)}` from the
 * parent instead would allocate a new function every render, so every memo
 * comparison would fail and the memo would do nothing at all.
 */
const CatChip = React.memo(function CatChip({ cat, locked, isFavs, isRecent, active, count, totalLabel, onPress, autoFocus, innerRef }) {
  return (
    <TVFocusable
      style={[styles.catChip, active && styles.catChipActive, locked && styles.catChipLocked]}
      onPress={() => onPress(cat.category_id)}
      hasTVPreferredFocus={autoFocus}
      innerRef={innerRef}
    >
      {/* Favorites/Recently Viewed/locked all get a leading Ionicon instead
          of a raw emoji — 🔒 (locked/adult categories, e.g. panels' own "For
          Adults" category) tofu'd on iOS same as 🕐 did baked into the old
          i18n string. */}
      <View style={styles.catNameRow}>
        {isFavs ? <Ionicons name="star" size={12} color={COLORS.gold} style={styles.catNameIcon} /> : null}
        {isRecent ? <Ionicons name="time-outline" size={12} color="#6fb3ff" style={styles.catNameIcon} /> : null}
        {locked ? <Ionicons name="lock-closed" size={12} color={COLORS.text} style={styles.catNameIcon} /> : null}
        <Text style={[styles.catName, isFavs && { color: COLORS.gold }, isRecent && { color: '#6fb3ff' }, active && styles.catTextActive]} numberOfLines={1}>
          {cat.category_name}
        </Text>
      </View>
      {/* Always rendered — count arriving later (background prefetch) or
          never (this section has no count concept) must NOT change row
          height, since that's exactly what breaks getItemLayout and causes
          a visible jump under the user's focus mid-scroll. Invisible instead
          of unmounted reserves the same space either way.
          The height lives on this wrapping View, NOT on the Text itself —
          an explicit height on a <Text> isn't reliably respected on Android
          (it can still size itself off the actual glyph content, a lone
          space measuring differently than real text like "Total: 23"),
          which is exactly why rows without a count yet still looked pinned
          toward the top after only the Text was given a fixed height. A
          View's height is unambiguous regardless of what's inside it. */}
      <View style={styles.catTotalBox}>
        <Text style={[styles.catTotal, active && styles.catTextActive, count == null && styles.catTotalHidden]} numberOfLines={1}>
          {count != null ? `${totalLabel}: ${count}` : ' '}
        </Text>
      </View>
    </TVFocusable>
  );
});

const ChannelRow = React.memo(function ChannelRow({ item, active, isFav, onPress, onLongPress, autoFocus, nextFocusLeft, nextFocusUp, innerRef }) {
  return (
    <TVFocusable
      style={[styles.row, active && styles.rowActive]}
      focusScale={1}
      activeOpacity={0.85}
      onPress={() => onPress(item)}
      nextFocusLeft={nextFocusLeft}
      nextFocusUp={nextFocusUp}
      innerRef={innerRef}
      // Hold OK/tap-and-hold for 1s to toggle favorite — long enough that
      // normal navigation presses never trigger it by accident, short enough
      // not to feel like the press was ignored (3s, then 1.5s did, per user testing).
      onLongPress={() => onLongPress(item)}
      delayLongPress={1000}
      hasTVPreferredFocus={autoFocus}
    >
      {/* resizeMethod=resize downsamples at decode: IPTV logos are often
          512px+ being drawn into a 28px box, and decoding them at full size is
          pure wasted heap on a low-memory device. fadeDuration=0 drops
          Android's default 300ms per-image fade-in. */}
      {item.logo
        ? <Image source={{ uri: item.logo }} style={styles.logo} resizeMode="contain" resizeMethod="resize" fadeDuration={0} />
        : <View style={[styles.logo, styles.logoPh]}><Ionicons name="radio-outline" size={12} color={COLORS.muted} /></View>}
      {/* Now-playing badge: a dark round chip with a gold play glyph, instead
          of the bare black text triangle that looked like a rendering
          glitch on the gold active row. */}
      {active ? (
        <View style={styles.playingBadge}>
          <Ionicons name="play" size={8} color={COLORS.gold} />
        </View>
      ) : null}
      {/* clock = this channel has catch-up / archive on the server */}
      {item.tvArchive ? <Ionicons name="time-outline" size={12} color={COLORS.text2} style={styles.catchupDot} /> : null}
      <Text style={[styles.rowName, active && { color: '#201500' }]} numberOfLines={1}>{item.name}</Text>
      {/* Vector star instead of the old emoji/text glyph — renders as a
          consistent, sharp gold star on every row state and every device,
          instead of varying with whatever emoji font the box ships. */}
      {isFav ? <Ionicons name="star" size={12} color={COLORS.gold} style={styles.rowFavStar} /> : null}
    </TVFocusable>
  );
});

const PosterTile = React.memo(function PosterTile({ item, isFav, onPress, onLongPress, autoFocus, nextFocusLeft, nextFocusUp, innerRef }) {
  return (
    // delayLongPress must match ChannelRow's 1000ms — without it, posters used
    // RN's 500ms default and a slightly slow tap was toggling favorites.
    <TVFocusable innerRef={innerRef} style={styles.poster} onPress={() => onPress(item)} onLongPress={() => onLongPress(item)} delayLongPress={1000} hasTVPreferredFocus={autoFocus} nextFocusLeft={nextFocusLeft} nextFocusUp={nextFocusUp}>
      {item.logo
        ? <Image source={{ uri: item.logo }} style={styles.posterImg} resizeMethod="resize" fadeDuration={0} />
        : <View style={[styles.posterImg, styles.logoPh]}><Ionicons name="film-outline" size={22} color={COLORS.muted} /></View>}
      {isFav ? <Ionicons name="star" size={12} color={COLORS.gold} style={styles.posterStar} /> : null}
      <Text style={styles.posterName} numberOfLines={2}>{item.name}</Text>
    </TVFocusable>
  );
});

export default function BrowseScreen({ route, navigation }) {
  const { tab } = route.params;
  const { t } = useI18n();
  const { xtCats, loadCategory, searchSection, categoryCount } = useBrowse();
  const { player, liveUri, liveHeaders, livePlaying, reportLiveError, reportLiveLoaded, liveItem, playLive, stopLive, getLastLive } = usePlayback();
  const { unlocked, unlockIfNeeded, lock, categoryIsAdult, itemIsAdult } = useAdultUnlock();
  const isFocused = useIsFocused();

  const [activeCat, setActiveCat] = useState(null);
  const [catItems, setCatItems] = useState([]);       // items of the active category
  const [itemsLoading, setItemsLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [searchItems, setSearchItems] = useState(null); // null = not searching
  const [searching, setSearching] = useState(false);
  // TV only. Tracks whether the search box currently has focus/the keyboard
  // is up, so the content grids below (ChannelRow/PosterTile) know to
  // suppress their own "focus row 0 on mount" behavior — without this,
  // hasTVPreferredFocus fired the instant the FIRST streamed-in search match
  // mounted (searchItems starts at [] and fills in via onMatches), silently
  // yanking D-pad focus out from under the still-open keyboard mid-typing.
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const searchInputRef = useRef(null);
  // Native node of the first result row — captured the same way
  // activeChanNode/activeChipNode are above, so onSearchSubmit can
  // imperatively push focus onto it via ViewCommands.requestTVFocus.
  // Needed because hasTVPreferredFocus only fires at MOUNT time (see the
  // comment on activeChanNode) — flipping isSearchFocused back to false
  // after the keyboard closes does NOT retroactively focus an
  // already-mounted row 0 on its own.
  const [firstResultNode, setFirstResultNode] = useState(null);
  const firstResultCb = useCallback((n) => { if (n) setFirstResultNode(n); }, []);
  const [favIds, setFavIds] = useState(new Set());
  const [favItems, setFavItems] = useState([]);
  const [recentItems, setRecentItems] = useState([]);
  const [catchupFor, setCatchupFor] = useState(null); // channel whose catch-up list is open

  // Closes the catch-up overlay on hardware back — this used to be RN
  // <Modal>'s own back-button interception via onRequestClose, lost when the
  // overlay moved to a plain View (see CatchupModal below).
  useEffect(() => {
    if (!catchupFor) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setCatchupFor(null); return true; });
    return () => sub.remove();
  }, [catchupFor]);

  // Content list refs — scrolled back to the top whenever the category
  // changes (see the effect below). Both lists keep a STATIC key
  // ("live-list"/"grid-list") so switching categories only swaps `data`
  // rather than remounting the list — good for performance (avoids
  // recreating hundreds of rows on every category tap), but it also means
  // FlatList's own scroll position silently carries over from the PREVIOUS
  // category: scroll to the bottom of a long channel list, tap a different
  // category, and it opened already scrolled down (sometimes past the end
  // of the new, possibly shorter list) instead of starting at the top.
  const liveListRef = useRef(null);
  const gridListRef = useRef(null);
  const catListRef = useRef(null);
  const loadSeq = useRef(0);
  const searchT = useRef(null);
  const searchSeq = useRef(0); // bumped on every new query/tab switch so a stale in-flight search can't overwrite fresher results

  // Native Android focus routing: pressing LEFT from the content lists must
  // land on the ACTIVE category chip, not whatever chip is geometrically
  // nearest (usually Favorites at the top). hasTVPreferredFocus can't do this
  // — it only affects initial focus when a view appears, not directional
  // D-pad moves — so the rows point their nextFocusLeft at the active chip's
  // native node instead, which Android's focus engine honors directly.
  const [activeChipNode, setActiveChipNode] = useState(null);
  const activeChipCb = useCallback((n) => { if (n) setActiveChipNode(n); }, []);
  const catFocusHandle = IS_TV && activeChipNode ? findNodeHandle(activeChipNode) : undefined;

  // Restoring focus to whatever channel you were actually watching (e.g.
  // after closing a catch-up recording, or exiting the fullscreen live
  // player back to this screen) needs an imperative nudge — the Browse
  // screen never unmounts under either of those (modal push / same-tab
  // return), so ChannelRow's hasTVPreferredFocus (a MOUNT-time-only signal)
  // doesn't refire on return. Track the active row's native node here and
  // re-request focus on it explicitly whenever this screen regains focus.
  const [activeChanNode, setActiveChanNode] = useState(null);
  const activeChanCb = useCallback((n) => { if (n) setActiveChanNode(n); }, []);
  // Runs the category/focus restore below AT MOST once per visit to this
  // screen — reset to false the moment focus is lost, flipped true once the
  // restore has actually landed on the right category. Without this, the
  // effect fired on EVERY activeCat change for ANY reason, including the
  // user manually tapping a different category while still on this screen —
  // which it read as "sidebar drifted, snap it back", instantly reverting
  // the tap. That's what made categories look "stuck" on the playing
  // channel's category: browsing away from it while it stayed active was
  // rendered impossible.
  const restoredThisVisitRef = useRef(false);
  // NOTE — why there's no "is this a return visit?" flag any more: earlier
  // attempts gated the scrolling below on a ref that was supposed to mean
  // "we've been here before", to avoid disturbing the lists on a cold
  // launch. That could never work: navigating Hub → Live TV POPS this
  // screen and PUSHES a fresh one, so the component remounts and every
  // useRef resets to its initial value — every visit looked like the first
  // one, and the scroll simply stopped happening at all.
  //
  // Centering (viewPosition 0.5) removes the need for that distinction
  // entirely. FlatList clamps the resulting offset to the list's real
  // scroll range, so an item near the start of the list can't be centered
  // and just stays where it is (offset 0) — the cold-launch case where the
  // sidebar must keep Favorites/Recently Viewed visible at the top fixes
  // ITSELF, with no flag, while a category or channel further down still
  // gets pulled into view. Exactly the ask: visible on screen, top or
  // middle doesn't matter, never needing a manual scroll.
  useEffect(() => {
    if (!isFocused) { restoredThisVisitRef.current = false; return; }
    if (tab !== 'live' || !liveItem || restoredThisVisitRef.current) return;
    // Exiting the fullscreen live player back to Browse doesn't go through
    // the tab-switch effect below (the tab never actually changed), so if
    // you'd browsed to a DIFFERENT category before going fullscreen, the
    // sidebar was left showing that other category — the playing channel's
    // own row wasn't even in the list to focus. Re-open its real category
    // first; the channel list re-render that follows re-fires activeChanCb
    // on the correct row, which re-triggers this same effect to finish the
    // job below.
    //
    // This used to be IS_TV-only, on the assumption phones didn't need it
    // because they have no D-pad focus to restore — but that missed that
    // going Hub → Live TV → Hub → Live TV again ALSO hits exactly this path
    // (tab param stays 'live' the whole round trip, so the [tab]-keyed
    // effect below never refires), and phones need their sidebar/category
    // corrected here too, not just TV's focus ring.
    if (activeCat !== liveItem.catId) { selectCategory(liveItem.catId, true); return; }
    restoredThisVisitRef.current = true; // only mark done once the category truly matches
    // Sidebar itself wasn't scrolling to show the restored category — it
    // could be highlighted correctly but sitting off-screen, well below
    // whatever the sidebar happened to be scrolled to.
    const catIdx = catIndexOf(liveItem.catId);
    if (catIdx >= 0) catListRef.current?.scrollToIndex({ index: catIdx, animated: false, viewPosition: 0.5, viewOffset: LIST_EDGE_GAP });
    if (IS_TV && activeChanNode) ViewCommands.requestTVFocus(activeChanNode);
  }, [isFocused, tab, liveItem, activeCat, activeChanNode]);

  // Same idea, one level up: pressing UP from the content list's TOP row
  // must land on the ACTIVE tab pill (Live TV/Movies/Series — whichever one
  // is actually open), not whatever tab button is geometrically nearest.
  // With three tab pills sitting side by side, plain spatial UP was landing
  // on a neighboring tab instead of the open one.
  const [activeTabNode, setActiveTabNode] = useState(null);
  const activeTabCb = useCallback((n) => { if (n) setActiveTabNode(n); }, []);
  const tabFocusHandle = IS_TV && activeTabNode ? findNodeHandle(activeTabNode) : undefined;

  const categories = xtCats?.[tab] || [];

  // Tab switch: instant — categories are already in memory; only the first
  // category's streams are fetched (Samsung-app style lazy loading).
  useEffect(() => {
    if (tab !== 'live') stopLive(); // leaving Live TV stops playback
    searchSeq.current++; // cancel any search still in flight from the previous tab
    setSearch('');
    setSearchItems(null);
    // Re-entering Live TV while a channel is already playing (mini player
    // survives Hub → Browse navigation via PlaybackContext) must open THAT
    // channel's own category — defaulting to the first category every time,
    // like every other tab does, left the sidebar on the wrong category and
    // the channel list simply didn't contain the channel that was playing.
    // Movies/Series have no liveItem to anchor to, but should still reopen
    // wherever you last left that tab — falls back to the first category
    // only the very first time a tab is ever visited (nothing remembered
    // yet) or if the remembered category no longer exists in the list.
    const remembered = lastCatByTab[tab];
    const rememberedValid = remembered != null && (
      remembered === FAVS || remembered === RECENT || categories.some((c) => c.category_id === remembered)
    );
    const first = (tab === 'live' && liveItem?.catId)
      ? liveItem.catId
      : rememberedValid ? remembered
      : categories.length ? categories[0].category_id : FAVS;
    selectCategory(first, true);
    refreshFavRecent();

    // Scroll the sidebar so the reopened category is actually on screen —
    // otherwise it's correctly selected but can sit far below wherever the
    // sidebar happened to be scrolled to. Centered rather than pinned to
    // the top: FlatList clamps the offset, so a category near the start of
    // the list simply doesn't move (Favorites/Recently Viewed stay visible
    // above it), while one further down gets pulled into view.
    const openedIdx = catIndexOf(first);
    if (openedIdx >= 0) catListRef.current?.scrollToIndex({ index: openedIdx, animated: false, viewPosition: 0.5, viewOffset: LIST_EDGE_GAP });

    // Live TV: resume the last-played channel, or auto-play the first channel
    // of the first category on the very first open — always in the mini player.
    //
    // Deferred with InteractionManager: kicking off a stream during the
    // Hub→Browse navigation made the channel start playing BEFORE the page had
    // finished opening, and on a low-power TV the decoder spinning up while the
    // screen was still laying out the channel list made the whole transition
    // crawl. Waiting for interactions to settle lets the page paint first, then
    // playback starts — the page opens fast, and the video comes a beat later.
    if (tab === 'live' && !liveItem) {
      // InteractionManager alone wasn't enough on TV: with the native-stack
      // transition running on the NATIVE thread, JS-side "interactions" can
      // report finished while the screen is still animating in, so the decoder
      // still spun up mid-transition and dragged it down. An extra fixed delay
      // on TV guarantees the page is fully painted and idle before the stream
      // starts — the page opens instantly, the video follows a beat later.
      let timer;
      let cancelled = false;
      const task = InteractionManager.runAfterInteractions(() => {
        const start = async () => {
          // In-memory first (instant, covers Hub ⇄ Live TV within a
          // session), then the persisted one, which is what makes the app
          // reopen on the channel you were last watching instead of the
          // first channel of the first category. The stored read is async,
          // so re-check nothing started playing (and that this effect
          // wasn't torn down) while it was in flight.
          let last = getLastLive();
          if (!last) {
            const stored = await Store.getLastLiveChannel();
            if (cancelled || getLastLive()) return;
            last = stored;
          }
          if (last) {
            // Resuming needs its own category's channel list too — playLive(item)
            // with no second argument leaves liveList empty, which is why the
            // fullscreen channel-list panel came up blank on resume.
            playLive(last);
            loadCategory('live', last.catId).then((chs) => { if (chs.length) playLive(last, chs); }).catch(() => {});
          } else if (categories.length) {
            loadCategory('live', categories[0].category_id)
              .then((chs) => { if (chs.length && !getLastLive()) playLive(chs[0], chs); })
              .catch(() => {});
          }
        };
        if (IS_TV) timer = setTimeout(start, 700); else start();
      });
      return () => { cancelled = true; task.cancel(); clearTimeout(timer); };
    }
  }, [tab]);

  // Leaving the Browse screen entirely (Home button, hardware back) stops live
  // playback AND re-locks adult content — the PIN unlock lasts for the visit
  // to this section, not for the whole app session.
  useEffect(() => () => { stopLive(); lock(); }, []);

  async function refreshFavRecent() {
    const favType = tab === 'live' ? 'live' : tab === 'movies' ? 'movie' : 'series';
    const [favs, rec] = await Promise.all([Store.favs(), Store.recent()]);
    const favForTab = favs.filter((f) => f.type === favType);
    setFavItems(favForTab);
    setRecentItems(rec.filter((f) => f.type === favType));
    setFavIds(new Set(favForTab.map(Store.idOf)));
  }

  async function toggleFav(it) {
    await Store.toggleFav(it);
    refreshFavRecent();
  }

  /**
   * Row index of a category within the SIDEBAR list, which isn't the same
   * as its index in `categories`: the sidebar prepends two virtual rows
   * (Favorites, Recently Viewed) before the real ones. Returns -1 if the
   * category isn't in the current list at all.
   */
  function catIndexOf(catId) {
    if (catId === FAVS) return 0;
    if (catId === RECENT) return 1;
    const i = categories.findIndex((c) => c.category_id === catId);
    return i >= 0 ? i + 2 : -1;
  }

  async function selectCategory(catId, skipGate) {
    if (!skipGate) {
      const raw = categories.find((c) => c.category_id === catId);
      if (raw && !(await unlockIfNeeded(raw))) return;
    }
    searchSeq.current++; // cancel any search still in flight
    setSearch('');
    setSearchItems(null);
    setActiveCat(catId);
    lastCatByTab[tab] = catId;
    // New category must always open at the top — see the ref comment above.
    // animated:false since this should read as "already there", not a
    // visible scroll animation every time you switch categories.
    liveListRef.current?.scrollToOffset({ offset: 0, animated: false });
    gridListRef.current?.scrollToOffset({ offset: 0, animated: false });
    if (catId === FAVS || catId === RECENT) { setCatItems([]); return; }
    const seq = ++loadSeq.current;
    setItemsLoading(true);
    try {
      const items = await loadCategory(tab, catId);
      if (seq === loadSeq.current) setCatItems(items);
    } catch (e) {
      if (seq === loadSeq.current) setCatItems([]);
    } finally {
      if (seq === loadSeq.current) setItemsLoading(false);
    }
  }

  // Search: debounce, then walk the section CATEGORY BY CATEGORY, keeping only
  // matches. Fetching the whole section in one request used to crash the app
  // outright on a large playlist (a native out-of-memory, not something a
  // try/catch can save) before a single result could even show. This bounds
  // peak memory to one category at a time and shows matches as they're found.
  function onSearchChange(text) {
    setSearch(text);
    clearTimeout(searchT.current);
    const q = text.trim().toLowerCase();
    const mySeq = ++searchSeq.current; // supersedes any still-running search
    if (!q) { setSearchItems(null); setSearching(false); return; }
    searchT.current = setTimeout(() => {
      setSearching(true);
      setSearchItems([]);
      searchSection(tab, q, {
        onMatches: (matches) => {
          if (searchSeq.current !== mySeq) return; // stale — a newer search or tab switch superseded this one
          setSearchItems((prev) => (prev || []).concat(matches));
        },
        shouldContinue: () => searchSeq.current === mySeq,
      })
        .catch(() => {})
        .finally(() => { if (searchSeq.current === mySeq) setSearching(false); });
    }, 350);
  }

  // Fires on the keyboard's own Enter/Search/Done key. Previously nothing
  // handled this at all (no ref, no onSubmitEditing, no Keyboard import
  // anywhere in the app) — pressing it did nothing, and the only way the
  // keyboard ever closed was Android's own unrelated OS default of
  // dismissing the IME on a hardware BACK press. Explicitly blurring here
  // closes the keyboard on purpose, and the imperative requestTVFocus push
  // is required because hasTVPreferredFocus won't retroactively focus row 0
  // once it flips true after being suppressed — see firstResultNode above.
  function onSearchSubmit() {
    searchInputRef.current?.blur();
    // items.length guard: without it, submitting before any results have
    // streamed in (or after a search that matched nothing) could push focus
    // onto a stale node left over from a previous, now-unmounted list.
    if (IS_TV && firstResultNode && items.length > 0) ViewCommands.requestTVFocus(firstResultNode);
  }

  const items = useMemo(() => {
    let list;
    if (searchItems !== null) list = searchItems;
    else if (activeCat === FAVS) list = favItems;
    else if (activeCat === RECENT) list = recentItems;
    else list = catItems;
    if (!unlocked) list = list.filter((it) => !itemIsAdult(it));
    return list;
  }, [searchItems, activeCat, catItems, favItems, recentItems, unlocked]);

  // Whether the currently-playing channel is actually IN this list — NOT
  // just whether something is playing at all. The channel row below used to
  // check the latter, which meant: once you'd started watching anything,
  // switching to a DIFFERENT category (where none of these rows match what's
  // playing) left every row's autoFocus false — nothing claimed preferred
  // focus, so a D-pad press from the category sidebar fell back to Android's
  // spatial nearest-neighbor guess instead of landing on row 0.
  const liveItemInThisList = useMemo(
    () => !!(liveItem && items.some((it) => Store.idOf(it) === Store.idOf(liveItem))),
    [liveItem, items]
  );

  // Phone has no D-pad focus ring to restore, but it does need the channel
  // LIST scrolled to the playing channel's row once its category is back —
  // otherwise the category is right but the row itself could be off-screen,
  // still reading as "lost my place". getItemLayout on this list makes
  // scrollToIndex synchronous/reliable even before the row has rendered.
  //
  // Same one-shot-per-visit gating as the category restore above, and for
  // the same reason: without it, this re-scrolled every time `items`
  // changed for ANY reason (toggling a favorite, list refresh) as long as
  // you happened to be sitting in the playing channel's own category —
  // yanking the list back to that row while you were trying to scroll
  // through it yourself.
  // Centered (0.5) rather than near the top, for the same self-clamping
  // reason as the sidebar — see the long comment on the restore effect
  // above. A channel near the start of its category doesn't move at all
  // (so the list opens cleanly at row 0 instead of a half-scrolled row),
  // while one further down is pulled into view.
  const scrolledThisVisitRef = useRef(false);
  useEffect(() => {
    if (!isFocused) { scrolledThisVisitRef.current = false; return; }
    if (IS_TV || tab !== 'live' || !liveItem || activeCat !== liveItem.catId || scrolledThisVisitRef.current) return;
    const idx = items.findIndex((it) => Store.idOf(it) === Store.idOf(liveItem));
    if (idx >= 0) {
      liveListRef.current?.scrollToIndex({ index: idx, animated: false, viewPosition: 0.5, viewOffset: LIST_EDGE_GAP });
      scrolledThisVisitRef.current = true;
    }
  }, [isFocused, tab, liveItem, activeCat, items]);

  async function selectLiveChannel(it) {
    if (!unlocked && itemIsAdult(it) && !(await unlockIfNeeded({ category_name: it.name }))) return;
    playLive(it, items);     // shared player + current list, for prev/next in fullscreen
    refreshFavRecent();
  }

  /**
   * First press on a channel puts it in the mini player; pressing the channel
   * that's ALREADY playing opens it fullscreen.
   *
   * This replaces a 350ms double-tap window, which a D-pad remote can't
   * reliably produce (and which made the second press a race even on touch).
   * Keying off "is this already the active channel" instead means there's no
   * timing to get right, and it reads the same on a remote and a phone.
   */
  async function handleChannelPress(it) {
    const alreadyActive = liveItem && Store.idOf(liveItem) === Store.idOf(it);
    logEvent('fullscreen', 'channel pressed: ' + it?.name, { alreadyActive: !!alreadyActive });
    if (alreadyActive) {
      goFullscreen();
      return;
    }
    await selectLiveChannel(it);
  }

  // iOS/VLC: the mini player must release its stream connection BEFORE the
  // fullscreen player opens its own — waiting for isFocused to flip false
  // isn't enough, since that only happens once the nav transition COMPLETES,
  // leaving mini + fullscreen connected simultaneously for the whole
  // transition (a panel with a 1-connection limit refuses the second — black
  // fullscreen). miniSuspended unmounts the mini in the SAME commit as the
  // navigate call; it resets when this screen regains focus.
  const [miniSuspended, setMiniSuspended] = useState(false);
  useEffect(() => { if (isFocused) { setMiniSuspended(false); logEvent('fullscreen', 'mini player resumed (screen refocused)'); } }, [isFocused]);
  // Fires the render AFTER miniSuspended actually flips true — the closest
  // JS-visible signal to "the mini <VideoView> has unmounted", since React
  // doesn't expose a callback for a native view actually tearing down.
  useEffect(() => { if (miniSuspended) logEvent('fullscreen', 'mini player suspended (unmounting)'); }, [miniSuspended]);

  // Was `if (IS_VLC) setMiniSuspended(true)` — reasoned as an iOS-only fix
  // (VLC's separate-connection-per-view problem), but the mini and fullscreen
  // <VideoView>s BOTH attach to the SAME shared player's video output on
  // Android too, and that attachment is exclusive — whichever view claims
  // the surface last wins, and the other is left showing nothing (a stuck
  // solid-color frame, not a transient glitch) until the loser unmounts.
  // React Navigation keeps Browse mounted underneath during the transition,
  // so without suspending the mini immediately BOTH views were racing for
  // the same surface on every "expand to fullscreen" — needs the same
  // immediate (same-commit, not waiting on isFocused) suspend on both
  // platforms, just for different underlying reasons.
  function goFullscreen() {
    logEvent('fullscreen', 'goFullscreen: suspending mini + navigating');
    setMiniSuspended(true);
    navigation.navigate('LivePlayer');
  }

  function expandToFullscreen() {
    if (!liveItem) return;
    goFullscreen();
  }

  async function openItem(it) {
    if (!unlocked && itemIsAdult(it) && !(await unlockIfNeeded({ category_name: it.name }))) return;
    await Store.addRecent(it);
    refreshFavRecent();
    if (it.type === 'series') { navigation.navigate('SeriesDetail', { item: it }); return; }
    if (it.type === 'movie') { navigation.navigate('MovieDetail', { item: it }); return; }
    navigation.navigate('Player', { url: it.url, name: it.name, kind: it.type, item: it });
  }

  // Stable identities for the handlers passed to the memoized list items. These
  // functions close over state that changes constantly (items, favIds, search),
  // so passing them directly would give every row a new prop each render and
  // defeat React.memo. Routing through a ref keeps the callback identity fixed
  // for the component's whole life while still always invoking the LATEST
  // handler, so rows only re-render when their own data actually changes.
  const handlers = useRef();
  handlers.current = { handleChannelPress, openItem, toggleFav, selectCategory };
  const onChannelPress = useCallback((it) => handlers.current.handleChannelPress(it), []);
  const onItemPress = useCallback((it) => handlers.current.openItem(it), []);
  const onItemLongPress = useCallback((it) => handlers.current.toggleFav(it), []);
  const onCategoryPress = useCallback((catId) => handlers.current.selectCategory(catId), []);

  const contentLoading = itemsLoading || searching;

  return (
    <View style={styles.wrap}>
      <LivingBackground dim />

      {/* ── TOP BAR — DPX PLAYER brand, pipe, Home + section pills, search ── */}
      <View style={styles.topBar}>
        <View style={styles.brand}>
          <Text style={styles.brandDpx}>DPX</Text>
          <Text style={styles.brandPlayer}> PLAYER</Text>
        </View>
        <View style={styles.tabPipe} />
        <View style={styles.tabRow}>
          <TVFocusable style={styles.tabBtn} onPress={() => { stopLive(); navigation.navigate('Hub'); }}>
            <Text style={styles.tabBtnText}>{`⌂ ${t('home')}`}</Text>
          </TVFocusable>
          {TABS.map((tb) => (
            <TVFocusable
              key={tb}
              style={[styles.tabBtn, tab === tb && styles.tabBtnActive]}
              onPress={() => tab !== tb && navigation.setParams({ tab: tb })}
              innerRef={IS_TV && tab === tb ? activeTabCb : undefined}
            >
              <Text style={[styles.tabBtnText, tab === tb && styles.tabBtnTextActive]}>
                {t(tb === 'live' ? 'liveTv' : tb === 'movies' ? 'movies' : 'series')}
              </Text>
            </TVFocusable>
          ))}
        </View>
        <View style={styles.searchWrap}>
          <Ionicons name="search-outline" size={13} color={COLORS.muted} style={styles.searchIco} />
          <TextInput
            ref={searchInputRef}
            style={styles.search}
            placeholder={t('searchPlaceholder')}
            placeholderTextColor={COLORS.muted}
            value={search}
            onChangeText={onSearchChange}
            onFocus={() => setIsSearchFocused(true)}
            onBlur={() => setIsSearchFocused(false)}
            onSubmitEditing={onSearchSubmit}
            returnKeyType="search"
          />
        </View>
      </View>

      {/* key={tab} → fully remount the columns on tab switch, so the layout &
          scroll position always start clean (no size/scroll-jump glitch). */}
      <View style={styles.mainBody} key={tab}>
        {/* ── LEFT SIDEBAR — categories ── */}
        <View style={[styles.sidebar, tab === 'live' ? styles.sidebarLive : styles.sidebarGrid]}>
          <FlatList
            ref={catListRef}
            data={[{ category_id: FAVS, category_name: t('favorites') }, { category_id: RECENT, category_name: t('recentlyViewed') }, ...categories]}
            keyExtractor={(c) => c.category_id}
            // TRUE on purpose — confirmed on a real 1GB-RAM box that leaving
            // this off (previously `false`) let every row you scrolled past
            // stay permanently mounted, each holding a decoded logo bitmap
            // that never got released. Memory climbed the entire time the
            // user scrolled (90MB → 428MB over ~30 minutes, watched live via
            // `adb shell logcat`'s am_pss records) until the OS killed the
            // process outright. windowSize + this together is what actually
            // bounds memory to "a few screens' worth of rows", not just this
            // comment's original claim of shrinking the pre-render window.
            //
            // This was briefly set to FALSE to stop a scroll flicker (rows
            // being detached/reattached at the viewport edge showed the
            // ambient background through the now-translucent chips). That
            // fixed the flicker but cost more than it saved: with it off,
            // every rendered row keeps its native views attached, so at
            // windowSize 5 the UI thread walks ~120 rows x ~7 views each on
            // every frame — which is what made scrolling lag even on a fast
            // phone. Back to TRUE.
            removeClippedSubviews={true}
            // EVERYTHING BELOW IS TUNED FOR A LIST OF PURE-TEXT ROWS, and is
            // deliberately far more aggressive than the channel list next to
            // it. The two lists look similar but cost wildly different
            // amounts per row: ChannelRow renders an <Image> (network fetch +
            // bitmap decode, and the thing that actually caused the
            // 90MB -> 428MB memory crash), while CatChip renders no image at
            // all — two <Text>s and two <View>s. Copying the channel list's
            // conservative numbers here (which is what was here before) meant
            // throttling a text list as if every row decoded a bitmap: at
            // maxToRenderPerBatch 8 per 60ms it could only build ~133 rows a
            // second, so a fast flick outran it and you watched it catch up.
            //
            // windowSize is in SCREENFULS, so 40 x ~14 visible rows is ~560
            // rows kept built — i.e. for any realistic playlist every category
            // is already built before you ever scroll to it, which is the goal
            // here. It stays a window rather than "render literally all" on
            // purpose: a monster playlist degrades gracefully instead of
            // freezing the app on open. Nothing is fetched by any of this —
            // the category names are all in memory already; this only controls
            // how many on-screen boxes are built ahead of you.
            windowSize={40}
            // Small first paint so opening Live TV is instant; the rest fills
            // in right behind it, off the critical path.
            initialNumToRender={14}
            maxToRenderPerBatch={30}
            updateCellsBatchingPeriod={30}
            // Was the one list on this screen without this — FlatList had to
            // measure every row's real layout before it could virtualize
            // correctly, which is slow on weak CPUs and is a big part of why
            // this specific list scrolled worse than the channel list next
            // to it (which already had getItemLayout). Only possible now
            // that every row is a fixed height (see catChip/CAT_CHIP_HEIGHT).
            getItemLayout={(_, index) => ({ length: CAT_CHIP_HEIGHT, offset: (CAT_CHIP_HEIGHT + CAT_CHIP_GAP) * index, index })}
            contentContainerStyle={{ padding: 7, gap: 5 }}
            renderItem={({ item, index }) => {
              const locked = item.category_id !== FAVS && item.category_id !== RECENT && !unlocked && categoryIsAdult(item);
              const isFavs = item.category_id === FAVS;
              const isRecent = item.category_id === RECENT;
              const active = activeCat === item.category_id && searchItems === null;
              const count = isFavs ? favItems.length : isRecent ? recentItems.length
                : categoryCount(tab, item.category_id);
              return (
                <CatChip
                  cat={item}
                  locked={locked}
                  isFavs={isFavs}
                  isRecent={isRecent}
                  active={active}
                  count={count}
                  totalLabel={t('total')}
                  onPress={onCategoryPress}
                  // Preferred focus is the ACTIVE category, not index 0. Before,
                  // the first chip always claimed it, so pressing LEFT from the
                  // channel list snapped focus back to the top of the category
                  // list instead of the category you're actually viewing.
                  autoFocus={active}
                  innerRef={IS_TV && active ? activeChipCb : undefined}
                />
              );
            }}
          />
        </View>

        {/* ── CONTENT ── */}
        <View style={[styles.content, tab === 'live' && styles.contentLive]}>
          {contentLoading ? (
            <View style={styles.contentLoading}>
              <ActivityIndicator color={COLORS.gold} size="large" />
            </View>
          ) : tab === 'live' ? (
            <FlatList
              ref={liveListRef}
              key="live-list"
              data={items}
              keyExtractor={(it) => it.streamId}
              // TRUE — see the sidebar's comment above. This is the list that
              // actually reproduced the crash: scrolling deep into a 200+
              // channel category with this off meant every row + its decoded
              // logo bitmap stayed mounted forever. windowSize alone only
              // limits the PRE-render range; clipping is what releases rows
              // once they've scrolled well past the viewport.
              removeClippedSubviews={true}
              windowSize={5}
              initialNumToRender={14}
              maxToRenderPerBatch={8}
              updateCellsBatchingPeriod={60}
              contentContainerStyle={{ padding: 7, gap: CHANNEL_ROW_GAP }}
              getItemLayout={(_, index) => ({ length: CHANNEL_ROW_HEIGHT, offset: (CHANNEL_ROW_HEIGHT + CHANNEL_ROW_GAP) * index, index })}
              renderItem={({ item, index }) => {
                const active = liveItem && Store.idOf(liveItem) === Store.idOf(item);
                return (
                  <ChannelRow
                    item={item}
                    active={active}
                    isFav={favIds.has(Store.idOf(item))}
                    onPress={onChannelPress}
                    onLongPress={onItemLongPress}
                    // The ACTIVE (currently playing) channel gets preferred
                    // focus, not always index 0 — same reasoning as the
                    // category chips above. Falls back to index 0 whenever
                    // the playing channel isn't in THIS list — either
                    // nothing's playing yet, or you're viewing a different
                    // category than what's currently on. Suppressed entirely
                    // while the search box has focus — see isSearchFocused.
                    autoFocus={!isSearchFocused && (active || (!liveItemInThisList && index === 0))}
                    innerRef={IS_TV && active ? activeChanCb : (IS_TV && index === 0 ? firstResultCb : undefined)}
                    nextFocusLeft={catFocusHandle}
                    nextFocusUp={index === 0 ? tabFocusHandle : undefined}
                  />
                );
              }}
              ListEmptyComponent={<Text style={styles.empty}>{activeCat === FAVS ? t('noFavorites') : activeCat === RECENT ? t('noRecent') : t('nothingHere')}</Text>}
            />
          ) : (
            <FlatList
              ref={gridListRef}
              key="grid-list"
              data={items}
              keyExtractor={(it) => it.streamId}
              numColumns={6}
              // Same unbounded-memory risk as the two lists above (posters
              // are remote images too, and a VOD category can run into the
              // thousands) — explicit true rather than relying on whatever
              // the platform default happens to be.
              removeClippedSubviews={true}
              // Each poster pulls a remote image, so a batch of 30 meant 30
              // simultaneous downloads + decodes — enough to stall a TV box's
              // CPU for seconds on a big category. Smaller batches keep the UI
              // responsive and paint the first screenful much sooner.
              initialNumToRender={12}
              maxToRenderPerBatch={6}
              updateCellsBatchingPeriod={60}
              windowSize={5}
              contentContainerStyle={{ padding: 10 }}
              // flex-start: a flex row stretches its children to the tallest one
              // by default, which let a poster tile grow into a tall empty
              // column. Each tile should keep its own natural height instead.
              columnWrapperStyle={{ gap: 8, alignItems: 'flex-start' }}
              renderItem={({ item, index }) => (
                <PosterTile
                  item={item}
                  isFav={favIds.has(Store.idOf(item))}
                  onPress={onItemPress}
                  onLongPress={onItemLongPress}
                  // Suppressed while the search box has focus — see
                  // isSearchFocused above.
                  autoFocus={index === 0 && !isSearchFocused}
                  innerRef={IS_TV && index === 0 ? firstResultCb : undefined}
                  // Only the FIRST column routes LEFT to the category chip —
                  // on inner columns LEFT must keep moving within the grid.
                  nextFocusLeft={index % 6 === 0 ? catFocusHandle : undefined}
                  // Only the first ROW (indices 0-5 of this 6-column grid)
                  // routes UP to the active tab pill — lower rows must keep
                  // moving UP within the grid instead.
                  nextFocusUp={index < 6 ? tabFocusHandle : undefined}
                />
              )}
              ListEmptyComponent={<Text style={styles.empty}>{activeCat === FAVS ? t('noFavorites') : activeCat === RECENT ? t('noRecent') : t('nothingHere')}</Text>}
            />
          )}
        </View>

        {/* ── MINI PLAYER + EPG — Live TV only ── */}
        {tab === 'live' ? (
          <MiniPlayerPanel
            item={liveItem}
            player={player}
            liveUri={liveUri}
            liveHeaders={liveHeaders}
            livePlaying={livePlaying}
            onLiveError={reportLiveError}
            onLiveLoaded={reportLiveLoaded}
            focused={isFocused && !miniSuspended}
            miniSuspended={miniSuspended}
            onExpand={expandToFullscreen}
            onCatchup={() => setCatchupFor(liveItem)}
            isFav={liveItem ? favIds.has(Store.idOf(liveItem)) : false}
            onToggleFav={() => liveItem && toggleFav(liveItem)}
            t={t}
          />
        ) : null}
      </View>

      {/* ── CATCH-UP — past programmes for the selected archive channel ── */}
      <CatchupModal
        channel={catchupFor}
        onClose={() => setCatchupFor(null)}
        onPlay={(prog) => {
          const url = Xtream.buildTimeshiftUrl(catchupFor.streamId, prog.start, prog.durationMin);
          const name = `${catchupFor.name} — ${prog.title}`;
          setCatchupFor(null);
          stopLive();
          // durationSec: a raw .ts timeshift stream carries NO duration
          // metadata for the player to read (bar showed 0:00/0:00) — but the
          // EPG knows exactly how long the programme is, so hand it over.
          navigation.navigate('Player', { url, name, kind: 'catchup', durationSec: prog.durationMin * 60 });
        }}
        t={t}
      />
    </View>
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;
const BLOCK_HOURS = 4; // generic fallback slot size for days with no EPG titles

function startOfDay(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }

/**
 * Catch-up list: past programmes still inside the channel's archive window.
 * Playback goes through the normal (seekable) player, since a recording is
 * finite — unlike live.
 *
 * Xtream's get_simple_data_table only returns whatever EPG metadata the panel
 * happens to have cached — in practice often just ~2 days, even when the
 * server actually KEEPS the full advertised archive (e.g. 7 days) of raw
 * recorded video. Being fully dependent on that metadata was the bug: a
 * channel with 7 days of real catch-up only ever showed 2 because that's all
 * the guide had titles for. Day tabs across the whole window fix it: any day
 * with EPG titles shows them as before; any day WITHOUT falls back to
 * generic timeshift time-blocks built directly from the archive window
 * itself, so the other days become reachable and watchable too — just
 * without a programme name.
 */
function CatchupModal({ channel, onClose, onPlay, t }) {
  const { width: winW, height: winH } = useWindowDimensions();
  const [epgList, setEpgList] = useState(null); // null = loading, [] = loaded but empty
  const [dayIdx, setDayIdx] = useState(0); // 0 = today, 1 = yesterday, …

  // Same fix as the category sidebar's nextFocusLeft: pressing UP from the
  // program list's TOP row must land on the ACTIVE day chip (the one
  // actually selected — "Today" by default), not whatever chip Android's
  // spatial nav decides is geometrically closest. Without this it landed on
  // some other day entirely, e.g. "07/19" while Today's programs were shown.
  const [activeDayNode, setActiveDayNode] = useState(null);
  const activeDayCb = useCallback((n) => { if (n) setActiveDayNode(n); }, []);
  const dayFocusHandle = IS_TV && activeDayNode ? findNodeHandle(activeDayNode) : undefined;

  useEffect(() => {
    let alive = true;
    setEpgList(null);
    setDayIdx(0);
    if (!channel?.streamId) return;
    Xtream.getSimpleDataTable(channel.streamId)
      .then((data) => {
        if (!alive) return;
        const now = Date.now();
        const windowMs = (channel.tvArchiveDuration || 1) * DAY_MS;
        const list = ((data && data.epg_listings) || [])
          .map((p) => {
            const startMs = Number(p.start_timestamp) * 1000;
            const stopMs = Number(p.stop_timestamp) * 1000;
            return {
              id: String(p.id ?? `${p.start_timestamp}`),
              title: Xtream.decodeB64(p.title) || '—',
              start: new Date(startMs),
              startMs,
              stopMs,
              durationMin: Math.max(1, Math.round((stopMs - startMs) / 60000)),
              generic: false,
            };
          })
          // finished already AND still inside the archive window
          .filter((p) => p.stopMs && p.stopMs < now && p.startMs > now - windowMs)
          .sort((a, b) => b.startMs - a.startMs); // newest first
        setEpgList(list);
      })
      .catch(() => { if (alive) setEpgList([]); });
    return () => { alive = false; };
  }, [channel?.streamId]);

  if (!channel) return null;

  const archiveDays = Math.max(1, Math.ceil(channel.tvArchiveDuration || 1));
  const days = Array.from({ length: archiveDays }, (_, i) => i);
  const now = Date.now();
  const today0 = startOfDay(now);

  function dayLabel(i) {
    if (i === 0) return t('catchupToday');
    if (i === 1) return t('catchupYesterday');
    return new Date(today0 - i * DAY_MS).toLocaleDateString([], { day: '2-digit', month: '2-digit' });
  }

  // Programmes for the selected day, from real EPG data if any exist there.
  const dayStart = today0 - dayIdx * DAY_MS;
  const dayEnd = dayStart + DAY_MS;
  const real = (epgList || []).filter((p) => p.startMs >= dayStart && p.startMs < dayEnd);

  // No titled EPG for this day → synthesize fixed time blocks straight from
  // the archive window so the day is still watchable.
  let progs = real;
  if (epgList !== null && real.length === 0) {
    const blocks = [];
    for (let h = 0; h < 24; h += BLOCK_HOURS) {
      const startMs = dayStart + h * 60 * 60 * 1000;
      const endMs = Math.min(startMs + BLOCK_HOURS * 60 * 60 * 1000, now);
      if (endMs <= startMs) continue; // block hasn't happened yet (today's future hours)
      blocks.push({
        id: 'blk-' + startMs,
        title: `${new Date(startMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} – ${new Date(endMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        start: new Date(startMs),
        startMs,
        durationMin: Math.round((endMs - startMs) / 60000),
        generic: true,
      });
    }
    progs = blocks.sort((a, b) => b.startMs - a.startMs);
  }

  // Plain absolute View, not RN's <Modal> — this app is landscape-locked,
  // and Modal presents a real second UIViewController, which crashes with
  // EXC_CRASH/SIGABRT on iOS during orientation negotiation. This overlay
  // pattern is what the rest of the app already uses (see PlayerScreen's
  // track/style panels). Explicit window width/height, not
  // StyleSheet.absoluteFillObject — same reasoning as LivePlayerScreen's
  // errorOverlay: a flex ancestor here doesn't reliably report its full
  // measured height back up, which was cropping this backdrop's coverage
  // instead of dimming the whole screen.
  return (
    <Pressable style={[cuStyles.backdrop, { position: 'absolute', top: 0, left: 0, width: winW, height: winH }]} onPress={onClose}>
        <Pressable style={cuStyles.card} onPress={() => {}}>
          <View style={cuStyles.head}>
            <Ionicons name="time-outline" size={15} color={COLORS.gold} />
            <Text style={cuStyles.title} numberOfLines={1}>{`${t('catchUp')} — ${channel.name}`}</Text>
            <CloseX onPress={onClose} style={cuStyles.close} />
          </View>
          <Text style={cuStyles.sub}>{channel.tvArchiveDuration} {t('daysOfArchive')}</Text>

          {/* Day tabs — the whole point of the fix: every day in the
              advertised archive window is reachable, not just whichever days
              the EPG cache happened to have titles for. */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={cuStyles.dayRow}>
            {days.map((i) => (
              <TVFocusable
                key={i}
                style={[cuStyles.dayChip, dayIdx === i && cuStyles.dayChipActive]}
                focusScale={1}
                onPress={() => setDayIdx(i)}
                innerRef={IS_TV && dayIdx === i ? activeDayCb : undefined}
              >
                <Text style={[cuStyles.dayChipText, dayIdx === i && cuStyles.dayChipTextActive]}>{dayLabel(i)}</Text>
              </TVFocusable>
            ))}
          </ScrollView>

          {epgList === null ? (
            <ActivityIndicator color={COLORS.gold} style={{ marginVertical: 24 }} />
          ) : progs.length === 0 ? (
            <Text style={cuStyles.empty}>{t('noCatchUp')}</Text>
          ) : (
            <>
              {progs[0]?.generic ? <Text style={cuStyles.genericNote}>{t('catchupNoGuideDay')}</Text> : null}
              <FlatList
                data={progs}
                keyExtractor={(p) => p.id}
                style={{ maxHeight: 230 }}
                contentContainerStyle={{ gap: 6, paddingVertical: 6 }}
                renderItem={({ item: p, index }) => (
                  <TVFocusable style={cuStyles.row} focusScale={1} onPress={() => onPlay(p)} hasTVPreferredFocus={index === 0} nextFocusUp={index === 0 ? dayFocusHandle : undefined}>
                    <Text style={cuStyles.when}>
                      {p.generic ? '' : `${p.start.toLocaleDateString([], { day: '2-digit', month: '2-digit' })}  `}
                      {p.generic ? '' : p.start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </Text>
                    <Text style={cuStyles.name} numberOfLines={1}>{p.title}</Text>
                    <Ionicons name="play" size={13} color={COLORS.gold} />
                  </TVFocusable>
                )}
              />
            </>
          )}
        </Pressable>
    </Pressable>
  );
}

const cuStyles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: {
    width: 460, maxWidth: '100%', backgroundColor: '#0d1420', borderRadius: 14,
    borderWidth: 1, borderColor: 'rgba(255,192,31,0.25)', padding: 14,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flex: 1, color: COLORS.text, fontSize: 14, fontWeight: '800' },
  close: { paddingHorizontal: 6, paddingVertical: 2 },
  sub: { color: COLORS.muted, fontSize: 11, marginTop: 4, marginBottom: 6 },
  dayRow: { gap: 7, paddingBottom: 10, paddingHorizontal: 2 },
  dayChip: { backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 13, paddingVertical: 6 },
  dayChipActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  dayChipText: { color: COLORS.text2, fontWeight: '700', fontSize: 11.5 },
  dayChipTextActive: { color: '#201500' },
  genericNote: { color: COLORS.muted, fontSize: 10.5, lineHeight: 15, marginBottom: 4, fontStyle: 'italic' },
  empty: { color: COLORS.muted, fontSize: 12.5, textAlign: 'center', paddingVertical: 22 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: 'rgba(255,255,255,0.04)',
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 9, paddingVertical: 9, paddingHorizontal: 11,
    overflow: 'hidden',
  },
  when: { color: COLORS.gold, fontSize: 11, fontWeight: '800', width: 92 },
  name: { flex: 1, color: COLORS.text2, fontSize: 12.5 },
  play: { color: COLORS.gold, fontSize: 13, fontWeight: '800' },
});

/** Live-preview panel bound to the shared player + TV guide, docked on the right. */
function MiniPlayerPanel({ item, player, liveUri, liveHeaders, livePlaying, onLiveError, onLiveLoaded, focused, miniSuspended, onExpand, onCatchup, isFav, onToggleFav, t }) {
  const [guide, setGuide] = useState(null);

  useEffect(() => {
    let alive = true;
    setGuide(null);
    if (!item?.streamId) return;
    Xtream.getShortEpg(item.streamId)
      .then((data) => {
        if (!alive) return;
        const now = Date.now();
        const progs = ((data && data.epg_listings) || [])
          .map((p) => {
            const startMs = Number(p.start_timestamp) * 1000;
            const stopMs = Number(p.stop_timestamp) * 1000;
            return { startMs, stopMs, title: Xtream.decodeB64(p.title) };
          })
          // Guide shows what's on NOW + what's coming — never finished programmes.
          .filter((p) => !p.stopMs || p.stopMs > now)
          .sort((a, b) => a.startMs - b.startMs)
          .slice(0, 6);
        setGuide(progs.map((p) => {
          const onNow = p.startMs <= now && p.stopMs > now;
          return {
            time: onNow ? 'NOW' : (p.startMs ? new Date(p.startMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''),
            title: p.title,
            now: onNow,
          };
        }));
      })
      .catch(() => { if (alive) setGuide([]); });
    return () => { alive = false; };
  }, [item?.streamId]);

  return (
    <View style={miniStyles.panel}>
      <TVFocusable activeOpacity={0.85} style={miniStyles.videoBox} onPress={onExpand} disabled={!item}>
        {item && !miniSuspended && (!IS_VLC || focused) ? (
          // key flips when the screen refocuses (returning from fullscreen) so the
          // VideoView re-attaches the shared player's surface — otherwise the mini
          // view stays black while audio keeps playing.
          //
          // !miniSuspended applies on BOTH platforms — see goFullscreen()'s
          // comment: Android's mini and fullscreen <VideoView>s share ONE
          // player, and attaching that player's video output to a surface is
          // exclusive, so leaving the mini mounted during the transition let
          // it win the race and left fullscreen showing a stuck blank frame.
          // This used to be `!IS_VLC || focused` alone, which on Android
          // reduces to always-true (`!IS_VLC` short-circuits it) — the
          // suspended check was silently never applied there at all.
          //
          // iOS/VLC additionally UNMOUNTS the mini player entirely while this
          // screen isn't focused (`!IS_VLC || focused`): unlike Android's
          // shared expo-video player (one player object, many views, ONE
          // stream connection), every mounted <VLCPlayer> is its own player
          // holding its own connection to the panel. With fullscreen open on
          // top, Browse stays mounted underneath — so mini + fullscreen were
          // TWO simultaneous connections to the same channel, and panels
          // with a 1-connection limit refused the second: fullscreen showed
          // black until closing it freed the mini's connection. Only one VLC
          // instance may ever be live at a time; remounting on refocus
          // reconnects the mini (the documented trade-off on this platform).
          // Mini player uses Stretch ("fill") on both platforms instead of
          // the crop/cover used everywhere else — a deliberate one-off for
          // this spot only. expo-video's contentFit is a genuinely wired
          // native prop (unlike VLC's on iOS), so Android just needed the
          // same value, no workaround required.
          <LiveVideoView key={`mini-${focused}`} player={player} uri={liveUri} headers={liveHeaders} playing={livePlaying} onError={onLiveError} onLoad={onLiveLoaded} style={StyleSheet.absoluteFill} contentFit="fill" />
        ) : (
          <View style={miniStyles.videoPh}><Ionicons name="radio-outline" size={22} color={COLORS.muted} /></View>
        )}
        {item && !IS_TV ? (
          // Phone only: floating overlay on the video (fine for touch; a D-pad
          // can't reach a button nested inside another focusable region, so TV
          // gets its own inline favorite button below instead).
          <TouchableOpacity style={miniStyles.favBtn} onPress={onToggleFav}>
            <Ionicons name={isFav ? 'star' : 'star-outline'} size={19} color={isFav ? COLORS.gold : '#fff'} />
          </TouchableOpacity>
        ) : null}
        {item ? (
          <View style={miniStyles.expandHint}><Text style={miniStyles.expandHintText}>⛶ {t('fullscreen')}</Text></View>
        ) : (
          <View style={miniStyles.pickHint}><Text style={miniStyles.pickHintText}>{t('selectChannel')}</Text></View>
        )}
      </TVFocusable>

      {item ? (
        <View style={miniStyles.nameRow}>
          <Text style={miniStyles.channelName} numberOfLines={1}>{item.name}</Text>
          {IS_TV ? (
            <TVFocusable style={miniStyles.favInline} onPress={onToggleFav}>
              <Ionicons name={isFav ? 'star' : 'star-outline'} size={16} color={isFav ? COLORS.gold : '#fff'} />
            </TVFocusable>
          ) : null}
          {item.tvArchive ? (
            <TVFocusable style={[miniStyles.catchupBtn, { flexDirection: 'row', alignItems: 'center', gap: 4 }]} onPress={onCatchup}>
              {/* Icon is a separate sibling from the Text, never a second
                  child WITHIN the same Text node — that multi-child form is
                  what intermittently dropped the label after a language
                  switch re-render on Android TV (see the Settings tab pills'
                  fix for the same bug). A plain View row sidesteps it. */}
              <Ionicons name="time-outline" size={10} color={COLORS.gold} />
              <Text style={miniStyles.catchupText}>{t('catchUp')}</Text>
            </TVFocusable>
          ) : null}
          <Text style={miniStyles.liveTag}>● {t('live')}</Text>
        </View>
      ) : null}

      {item ? (
        <View style={miniStyles.guide}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 8 }}>
            <Ionicons name="calendar-outline" size={11} color={COLORS.gold} />
            <Text style={[miniStyles.guideLabel, { marginBottom: 0 }]}>{t('tvGuide')}</Text>
          </View>
          {guide === null ? (
            <ActivityIndicator color={COLORS.gold} size="small" style={{ marginTop: 8 }} />
          ) : guide.length === 0 ? (
            <Text style={miniStyles.guideEmpty}>{t('noGuide')}</Text>
          ) : (
            <ScrollView showsVerticalScrollIndicator={false}>
              {guide.map((p, i) => (
                <View key={i} style={[miniStyles.guideRow, p.now && miniStyles.guideRowNow]}>
                  <Text style={[miniStyles.guideTime, p.now && { color: COLORS.gold }]}>{p.time}</Text>
                  <Text style={miniStyles.guideTitle} numberOfLines={1}>{p.title}</Text>
                </View>
              ))}
            </ScrollView>
          )}
        </View>
      ) : null}
    </View>
  );
}

const miniStyles = StyleSheet.create({
  // No background — Windows' .preview-panel doesn't paint one either, so the
  // living background carries straight through. The gold seam stays as the
  // divider.
  panel: { flex: 2, borderLeftWidth: 1, borderLeftColor: 'rgba(255,184,0,0.18)', padding: 14 },
  // ~50% of the panel height for the video; the rest is the scrollable EPG.
  videoBox: { width: '100%', height: '48%', backgroundColor: '#000', borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255,192,31,0.25)' },
  videoPh: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,.04)' },
  // Same glass-and-gold circle recipe as the fullscreen player's CH buttons,
  // so the floating favorite reads as a designed control, not a stray glyph.
  favBtn: {
    position: 'absolute', top: 8, right: 8, width: 36, height: 36, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(8,12,18,0.72)', borderWidth: 1.5, borderColor: 'rgba(255,192,31,0.55)',
    shadowColor: COLORS.gold, shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 0 }, elevation: 5,
  },
  // includeFontPadding:false — Android pads text glyphs below the baseline,
  // which is what pushed the star visibly off-center inside its circle.
  favIcon: { color: '#fff', fontSize: 19, includeFontPadding: false, textAlign: 'center' },
  favInline: { width: 30, height: 26, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  fav: { color: '#fff', fontSize: 18 },
  expandHint: { position: 'absolute', bottom: 8, right: 8, backgroundColor: 'rgba(0,0,0,.65)', borderRadius: 7, paddingHorizontal: 9, paddingVertical: 4 },
  expandHintText: { color: '#fff', fontSize: 11.5, fontWeight: '700' },
  pickHint: { position: 'absolute', bottom: 8, left: 8, right: 8, alignItems: 'center' },
  pickHintText: { color: COLORS.text2, fontSize: 12, fontWeight: '600' },
  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 9 },
  channelName: { color: COLORS.text, fontWeight: '800', fontSize: 14, flex: 1 },
  catchupBtn: { backgroundColor: 'rgba(255,192,31,0.12)', borderWidth: 1, borderColor: 'rgba(255,192,31,0.35)', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  catchupText: { color: COLORS.gold, fontSize: 10, fontWeight: '800' },
  liveTag: { color: COLORS.red, fontWeight: '800', fontSize: 10, letterSpacing: 0.5 },
  guide: { marginTop: 10, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)', paddingTop: 9, flex: 1 },
  guideLabel: { color: COLORS.gold, fontSize: 11, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 8 },
  guideEmpty: { color: COLORS.muted, fontSize: 12 },
  guideRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 9, borderRadius: 8, backgroundColor: 'rgba(255,255,255,.03)', borderWidth: 1, borderColor: COLORS.border, marginBottom: 5 },
  guideRowNow: { backgroundColor: 'rgba(255,184,0,.1)', borderColor: 'rgba(255,184,0,.35)' },
  guideTime: { color: COLORS.muted, fontSize: 11, fontWeight: '800', width: 52 },
  guideTitle: { color: COLORS.text2, fontSize: 12, flex: 1 },
});

const styles = StyleSheet.create({
  wrap: { flex: 1, flexDirection: 'column', backgroundColor: '#060a12' },

  topBar: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 7,
    borderBottomWidth: 1, borderBottomColor: 'rgba(255,192,31,0.16)', backgroundColor: 'rgba(6,10,18,0.85)',
  },
  brand: { flexDirection: 'row', alignItems: 'baseline' },
  brandDpx: { color: COLORS.gold, fontWeight: '900', fontSize: 16, letterSpacing: 1 },
  brandPlayer: { color: COLORS.text, fontWeight: '300', fontSize: 13, letterSpacing: 2 },
  tabPipe: { width: 1, height: 18, backgroundColor: 'rgba(255,255,255,0.12)' },
  tabRow: { flexDirection: 'row', gap: 6, flex: 1 },
  tabBtn: { paddingVertical: 6, paddingHorizontal: 15, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  tabBtnActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  tabBtnText: { color: COLORS.text2, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4 },
  tabBtnTextActive: { color: '#201500' },
  searchWrap: {
    flexDirection: 'row', alignItems: 'center', width: 200, backgroundColor: 'rgba(0,0,0,0.35)',
    borderRadius: 999, borderWidth: 1, borderColor: 'rgba(255,192,31,0.22)', paddingHorizontal: 11,
  },
  searchIco: { fontSize: 11, marginRight: 5 },
  search: { flex: 1, paddingVertical: 6, color: COLORS.text, fontSize: 12 },

  // Transparent, like Windows' .main-body / .sidebar-cats / .content-area —
  // none of them paint a background, which is the whole reason the living
  // background reads across the page there. Ours used to paint every panel
  // opaque #070c16 "so the background isn't recomposited under scrolling
  // lists", which did hide it completely — and hid the texture with it. The
  // background is a single static memoized layer, so compositing it under a
  // list is cheap; the real scroll wins came from elsewhere (memoized rows,
  // no per-frame focus shadows, one view per row instead of two).
  mainBody: { flex: 1, flexDirection: 'row' },
  sidebar: { borderRightWidth: 1, borderRightColor: COLORS.border },
  sidebarLive: { flex: 1.05 },    // Live TV: categories : channels : mini-player (wider cats now numbers are gone)
  sidebarGrid: { width: 210 },    // Movies/Series: fixed, wide enough for full names
  // Fixed height (was auto-sizing from content) so every row is IDENTICAL
  // whether or not its count has loaded yet — the sidebar FlatList can then
  // use getItemLayout below instead of measuring each row, which was the
  // single biggest lever for scroll smoothness on weak hardware (same trick
  // the live channel list already used). A row that resizes the instant its
  // background-prefetched count arrives also visibly jumped under your
  // thumb/focus while scrolling — reserving the space fixes that too.
  catChip: { height: CAT_CHIP_HEIGHT, justifyContent: 'center', backgroundColor: LIST_TILE_BG, borderRadius: 9, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 10 },
  catChipActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  catChipLocked: { borderColor: 'rgba(240,82,75,.25)' },
  catNameRow: { flexDirection: 'row', alignItems: 'center' },
  catNameIcon: { marginRight: 4 },
  catName: { flexShrink: 1, color: COLORS.text, fontSize: 12, fontWeight: '700' },
  // The fixed height lives on catTotalBox (a plain View), not on this Text —
  // see the comment in CatChip's JSX for why an explicit height on the Text
  // itself wasn't reliably enough: a lone space (the invisible placeholder
  // shown while a category's count hasn't loaded) can still measure
  // differently than real text like "Total: 23" regardless of a height style
  // on the Text, so rows with a real total centered fine while rows on the
  // placeholder stayed pinned toward the top.
  catTotalBox: { height: 13, marginTop: 2, justifyContent: 'center' },
  catTotal: { color: COLORS.muted, fontSize: 10, lineHeight: 13, fontWeight: '600' },
  catTotalHidden: { opacity: 0 },
  catTextActive: { color: '#201500' },

  content: { flex: 1 },
  contentLive: { flex: 1.2, borderRightWidth: 1, borderRightColor: COLORS.border }, // Live TV: categories:channels:mini-player ≈ 20:30:50
  contentLoading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 9, backgroundColor: LIST_TILE_BG, borderRadius: 8,
    borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 9, height: CHANNEL_ROW_HEIGHT,
  },
  rowActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  // A solid white tile made transparent-white logo artwork (the vast
  // majority of channel logos) invisible against it. A neutral translucent
  // slate tile sits between black and white, so both light and dark logos
  // stay visible instead of only colored ones.
  logo: { width: 24, height: 24, borderRadius: 6, backgroundColor: 'rgba(230,235,245,0.12)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', padding: 2 },
  logoPh: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,.06)' },
  rowName: { color: COLORS.text, fontSize: 12.5, fontWeight: '600', flex: 1 },
  playingBadge: {
    width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(32,21,0,0.85)',
    alignItems: 'center', justifyContent: 'center',
  },
  playingTri: { color: COLORS.gold, fontSize: 9, includeFontPadding: false, textAlign: 'center', marginLeft: 1 },
  catchupDot: { fontSize: 11 },
  rowFavStar: { color: COLORS.gold, fontSize: 12, marginLeft: 4 },
  // borderRadius here (matching posterImg's) so the TVFocusable gold focus
  // border traces the same rounded shape as the image inside instead of
  // framing it with a sharp square.
  poster: { flex: 1 / 6, marginBottom: 8, borderRadius: 8 },
  posterImg: { width: '100%', aspectRatio: 2 / 3, borderRadius: 8, backgroundColor: COLORS.bg2 },
  posterStar: { position: 'absolute', top: 3, right: 6, color: COLORS.gold, fontSize: 12 },
  posterName: { color: COLORS.text2, fontSize: 9.5, marginTop: 3, lineHeight: 12 },
  empty: { color: COLORS.muted, textAlign: 'center', marginTop: 30, paddingHorizontal: 20, fontSize: 12 },
});
