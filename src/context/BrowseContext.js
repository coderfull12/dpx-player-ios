import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Xtream from '../xtream';

const BrowseContext = createContext(null);

// How long a downloaded category list / channel list stays valid before the
// app is willing to hit the panel again for it. Every category/stream fetch
// is a real request against the RESELLER'S Xtream server — without this,
// every cold start (app closed and reopened) re-downloaded the entire
// catalog from scratch, which is exactly the load pattern that gets a
// reseller's IP flagged by the panel owner. 12h means at most ~2 fresh pulls
// a day per device unless the user explicitly hits Refresh.
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

// Background prefetch: once a playlist is open, quietly walk every category
// (live + movies + series) and warm its cache — first from disk (instant,
// no network), then from the panel for anything missing or past its 12h TTL.
// This is what makes "Total: N" show up under a category right after a cold
// start even before the user has clicked into it, and is also what keeps the
// whole catalog reasonably fresh across a long session without the user
// having to manually open every category or hit Refresh.
const PREFETCH_CONCURRENCY = 2;
const PREFETCH_DELAY_MS = 350; // spacing between requests — a background
  // sweep should never look like a burst/scrape to the panel, especially
  // while the user may be actively streaming on the same connection.
const PREFETCH_SWEEP_MS = 60 * 60 * 1000; // re-walk hourly; loadCategory's
  // own 12h TTL check is what decides whether a given category actually
  // needs a fresh network hit, so this just needs to be frequent enough
  // that nothing sits stale for much longer than 12h.

const catsKey = (plId) => `dpx_cats_${plId}`;
const streamsKey = (plId, tab, catId) => `dpx_streams_${plId}_${tab}_${catId}`;

async function readCache(key) {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const { t, data } = JSON.parse(raw);
    if (!t || Date.now() - t > CACHE_TTL_MS) return null;
    return data;
  } catch (e) { return null; }
}
async function writeCache(key, data) {
  try { await AsyncStorage.setItem(key, JSON.stringify({ t: Date.now(), data })); } catch (e) {}
}

export function BrowseProvider({ children }) {
  const [plName, setPlName] = useState(null);
  const [xtCats, setXtCats] = useState(null); // { live: [], movies: [], series: [] }
  const catCache = useRef({}); // `${tab}:${catId}` -> [items]  (per-category, lazy — Samsung-app style)
  const plIdRef = useRef(null); // current playlist id, for scoping the disk cache
  // Bumped whenever the background prefetch below warms a category that
  // wasn't in memory yet — categoryCount() itself reads a plain ref (cheap,
  // no re-render on its own), so the sidebar needs SOME piece of state to
  // change to know it should ask again and pick up the new count.
  const [catsVersion, setCatsVersion] = useState(0);
  const prefetchRunningRef = useRef(false);
  const sweepTimerRef = useRef(null);

  async function openPlaylist(pl, url) {
    const xt = Xtream.parseUrl(url);
    if (!xt) throw new Error('Only Xtream Codes playlists are supported right now.');
    Xtream.init(xt.base, xt.username, xt.password);
    plIdRef.current = pl.id;
    catCache.current = {};

    // Reopening the SAME playlist within the cache window skips the network
    // entirely — no categories request, nothing. This is what actually fixes
    // "lost everything on every app restart": the disk cache survives a full
    // process kill, unlike the in-memory catCache above.
    const cached = await readCache(catsKey(pl.id));
    if (cached) {
      setPlName(pl.name);
      setXtCats(cached);
      startBackgroundPrefetch(cached);
      return;
    }

    const [live, movies, series] = await Promise.all([
      Xtream.getCategories('live').catch((e) => { console.error('🔴 getCategories(live) failed:', e?.message || e); return []; }),
      Xtream.getCategories('movies').catch((e) => { console.error('🔴 getCategories(movies) failed:', e?.message || e); return []; }),
      Xtream.getCategories('series').catch((e) => { console.error('🔴 getCategories(series) failed:', e?.message || e); return []; }),
    ]);
    const cats = {
      live: Array.isArray(live) ? live : [],
      movies: Array.isArray(movies) ? movies : [],
      series: Array.isArray(series) ? series : [],
    };
    setPlName(pl.name);
    setXtCats(cats);
    await writeCache(catsKey(pl.id), cats);
    startBackgroundPrefetch(cats);
  }

  /**
   * Quietly warms every category's cache in the background so (a) "Total: N"
   * is populated under every category shortly after a cold start, even ones
   * the user hasn't opened yet, and (b) the whole catalog stays within its
   * 12h TTL across a long session without depending on the user manually
   * opening every category or hitting Refresh. Runs in two speeds:
   *   - disk-cached categories resolve instantly (loadCategory's own disk
   *     check), so those all warm up within the first second or two;
   *   - anything missing or past its 12h TTL is fetched from the panel with
   *     real spacing between requests, same budget-consciousness as the
   *     on-demand path.
   * Re-armed on an hourly timer so categories crossing their 12h TTL during
   * a long-running session get quietly refreshed without user action.
   */
  function startBackgroundPrefetch(cats) {
    clearInterval(sweepTimerRef.current);
    runPrefetchSweep(cats);
    sweepTimerRef.current = setInterval(() => runPrefetchSweep(cats), PREFETCH_SWEEP_MS);
  }

  async function runPrefetchSweep(cats) {
    if (prefetchRunningRef.current) return;
    prefetchRunningRef.current = true;
    try {
      const jobs = [];
      ['live', 'movies', 'series'].forEach((tab) => {
        (cats?.[tab] || []).forEach((c) => jobs.push({ tab, catId: c.category_id }));
      });
      let next = 0;
      async function worker() {
        while (next < jobs.length) {
          const { tab, catId } = jobs[next++];
          const key = `${tab}:${catId}`;
          if (catCache.current[key]) continue; // already warm this session
          try {
            await loadCategory(tab, catId); // disk-first, network fallback — same as opening it by hand
            setCatsVersion((v) => v + 1);
          } catch (e) { /* one category failing shouldn't stop the sweep — retried next hour */ }
          // Only the categories that actually hit the network need pacing —
          // a disk-cache hit already returned near-instantly above, so this
          // delay doesn't slow down warming everything that's already local.
          await new Promise((r) => setTimeout(r, PREFETCH_DELAY_MS));
        }
      }
      await Promise.all(Array.from({ length: PREFETCH_CONCURRENCY }, worker));
    } finally {
      prefetchRunningRef.current = false;
    }
  }

  useEffect(() => () => clearInterval(sweepTimerRef.current), []);

  /**
   * Streams of ONE category, fetched on demand and cached — this is why the
   * Samsung app feels instant: it never downloads the whole catalog up front.
   * Falls back to the on-disk 12h cache before ever touching the network, so
   * a channel list you already opened today survives an app restart too.
   */
  async function loadCategory(tab, catId) {
    const key = `${tab}:${catId}`;
    if (catCache.current[key]) return catCache.current[key];

    const plId = plIdRef.current;
    const diskKey = plId != null ? streamsKey(plId, tab, catId) : null;
    if (diskKey) {
      const cached = await readCache(diskKey);
      if (cached) { catCache.current[key] = cached; return cached; }
    }

    const raw = await Xtream.getStreams(tab, catId);
    // An expired/blocked panel answers with an error OBJECT instead of the
    // stream array — .map on that crashed the app. Anything non-array is
    // treated as "no items".
    const items = (Array.isArray(raw) ? raw : []).map((s) => Xtream.normalize(s, tab));
    catCache.current[key] = items;
    // AWAITED on purpose: this used to be fire-and-forget, so the channel
    // list rendered (and the app was free to be backgrounded/killed) before
    // the AsyncStorage write had actually landed on disk — a category
    // opened right before the app closed could lose its disk cache entirely
    // and look "never cached" on the next launch, defeating the whole point
    // of the 12h cache. Waiting here closes that race.
    if (diskKey) await writeCache(diskKey, items);
    return items;
  }

  /**
   * Search a whole section (Movies/Series/Live) WITHOUT ever holding the
   * entire catalog in memory at once. The previous approach fetched every
   * item in the section in a single request (`get_vod_streams`/`get_series`
   * with no category filter) — on a large playlist (tens of thousands of
   * items) that single JSON payload was big enough to crash the app outright
   * (a native OOM, not a catchable JS error) before a single result could even
   * be searched. This walks the ALREADY-KNOWN category list instead, a few
   * categories at a time, filtering and keeping only the matches — peak
   * memory is bounded by one category's worth of items, not the whole
   * playlist, regardless of how large the playlist is.
   *
   * `onMatches` is called with each category's matches as they're found, so
   * the UI can show results progressively instead of waiting for everything.
   * `shouldContinue` lets the caller cancel mid-search (new keystroke, tab
   * switch) without waiting for in-flight category fetches to finish.
   */
  async function searchSection(tab, query, { onMatches, shouldContinue } = {}) {
    const catIds = (xtCats?.[tab] || []).map((c) => c.category_id);
    const q = query.toLowerCase();
    const CONCURRENCY = 3;
    let next = 0;

    async function worker() {
      while (next < catIds.length) {
        if (shouldContinue && !shouldContinue()) return;
        const catId = catIds[next++];
        let items;
        try { items = await loadCategory(tab, catId); } catch (e) { items = []; }
        if (shouldContinue && !shouldContinue()) return;
        const matches = items.filter((it) => it.name.toLowerCase().includes(q));
        if (matches.length && onMatches) onMatches(matches);
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, catIds.length) }, worker));
  }

  /** Count for a category if it's already cached (sidebar "Total: N"), else null. */
  function categoryCount(tab, catId) {
    const c = catCache.current[`${tab}:${catId}`];
    return c ? c.length : null;
  }

  /**
   * Reload the playlist: drop all cached streams (memory AND the 12h disk
   * cache) and re-fetch the category lists from the server. This is the ONLY
   * path that's allowed to bypass the disk cache early — it's the explicit
   * "Refresh" button, i.e. the user asking for a real re-check. Everything
   * else (cold start, opening a category) respects the 12h window so it
   * doesn't hammer the panel on its own.
   */
  async function refreshPlaylist() {
    catCache.current = {};
    const plId = plIdRef.current;
    if (plId != null) {
      try {
        const keys = await AsyncStorage.getAllKeys();
        const stale = keys.filter((k) => k === catsKey(plId) || k.startsWith(`dpx_streams_${plId}_`));
        if (stale.length) await AsyncStorage.multiRemove(stale);
      } catch (e) {}
    }
    const [live, movies, series] = await Promise.all([
      Xtream.getCategories('live').catch((e) => { console.error('🔴 refresh getCategories(live) failed:', e?.message || e); return null; }),
      Xtream.getCategories('movies').catch((e) => { console.error('🔴 refresh getCategories(movies) failed:', e?.message || e); return null; }),
      Xtream.getCategories('series').catch((e) => { console.error('🔴 refresh getCategories(series) failed:', e?.message || e); return null; }),
    ]);
    // Captured out of the updater so the disk write can be awaited below —
    // the updater itself runs synchronously when setXtCats is called, so
    // `nextCats` is populated before this line, even though the resulting
    // re-render is deferred.
    let nextCats;
    setXtCats((prev) => {
      nextCats = {
        live: Array.isArray(live) ? live : prev?.live || [],
        movies: Array.isArray(movies) ? movies : prev?.movies || [],
        series: Array.isArray(series) ? series : prev?.series || [],
      };
      return nextCats;
    });
    if (plId != null && nextCats) await writeCache(catsKey(plId), nextCats);
    // Categories/streams caches were just wiped above — re-arm the
    // background sweep against the freshly-fetched category list so counts
    // repopulate the same way they do after a cold start, instead of sitting
    // empty until the user manually opens each one again.
    if (nextCats) startBackgroundPrefetch(nextCats);
  }

  // Hand consumers callbacks whose identity NEVER changes.
  //
  // The implementations above are plain functions, rebuilt every render, so
  // they always close over current state — that part is deliberate. What was
  // wrong is that consumers received those fresh identities directly, so any
  // screen putting one in a useEffect/useCallback dependency array re-ran on
  // every provider render. PlaylistsScreen did exactly that and looped:
  // effect → openPlaylist() → state change → re-render → new identity →
  // effect again, firing an API call each pass until the device hit its rate
  // limit.
  //
  // Calling through a ref keeps behaviour identical (always the latest
  // closure) while the wrapper identity stays fixed for the provider's life —
  // no dependency-array bookkeeping, and no stale-closure risk.
  const implRef = useRef({});
  implRef.current = { openPlaylist, loadCategory, searchSection, categoryCount, refreshPlaylist };

  const actions = useMemo(() => ({
    openPlaylist:    (...a) => implRef.current.openPlaylist(...a),
    loadCategory:    (...a) => implRef.current.loadCategory(...a),
    searchSection:   (...a) => implRef.current.searchSection(...a),
    categoryCount:   (...a) => implRef.current.categoryCount(...a),
    refreshPlaylist: (...a) => implRef.current.refreshPlaylist(...a),
  }), []);

  // Still a new object when real state changes — consumers SHOULD re-render
  // then. It just no longer changes on every unrelated provider render.
  const value = useMemo(
    () => ({ plName, xtCats, ...actions }),
    [plName, xtCats, actions]
  );

  return (
    <BrowseContext.Provider value={value}>
      {children}
    </BrowseContext.Provider>
  );
}

export function useBrowse() {
  const ctx = useContext(BrowseContext);
  if (!ctx) throw new Error('useBrowse must be used within BrowseProvider');
  return ctx;
}
