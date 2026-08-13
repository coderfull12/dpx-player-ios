import React, { useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, Image, ActivityIndicator, StyleSheet, Linking, findNodeHandle, BackHandler } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import TVFocusable from '../components/TVFocusable';
import ResumeModal from '../components/ResumeModal';
import { IS_TV } from '../tv';
import { COLORS } from '../config';
import { useI18n } from '../i18n';
import * as Xtream from '../xtream';
import * as Store from '../store';

/** ★★★☆☆ from a rating that may be /5 or /10. */
function Stars({ rating }) {
  const r = Number(rating) || 0;
  const outOf5 = r > 5 ? r / 2 : r;
  const full = Math.round(outOf5);
  return (
    <View style={styles.starsRow}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Text key={i} style={[styles.star, i <= full ? { color: COLORS.gold } : { color: 'rgba(255,255,255,0.25)' }]}>★</Text>
      ))}
      {r ? <Text style={styles.ratingNum}>{outOf5.toFixed(1)}</Text> : null}
    </View>
  );
}

export default function SeriesDetailScreen({ route, navigation }) {
  const { item } = route.params;
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState(null);
  const [season, setSeason] = useState(null);
  const [isFav, setIsFav] = useState(false);
  const [resumeAsk, setResumeAsk] = useState(null); // { ep, epItem, resume }, while the prompt is open
  const [epProgress, setEpProgress] = useState({}); // ep.id → watched fraction (0..1)

  // Cancels the resume prompt on hardware back — this used to be RN
  // <Modal>'s own back-button interception via onRequestClose, lost when
  // ResumeModal moved to a plain overlay View.
  useEffect(() => {
    if (!resumeAsk) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setResumeAsk(null); return true; });
    return () => sub.remove();
  }, [resumeAsk]);
  // Drives the "Watch Season" button's LABEL — "Resume" instead of "Watch
  // Season" whenever there's a last-watched-episode record for this series,
  // the exact same signal watchSeason() itself uses to decide whether to
  // resume or start at episode 1.
  const [hasResume, setHasResume] = useState(false);
  const isFocused = useIsFocused();

  // Android TV's default DOWN navigation from "Watch Season" is spatial: it
  // jumps to whichever season chip happens to sit closest under the button's
  // X position, which is season 1 only by coincidence — on this screen it
  // landed on season 4 instead. Pin DOWN explicitly to season 1's chip (the
  // first one in the row) via its native node handle so it's always correct
  // regardless of button/chip alignment.
  const [firstSeasonHandle, setFirstSeasonHandle] = useState(null);
  const firstSeasonChipRef = (node) => { if (node) setFirstSeasonHandle(findNodeHandle(node)); };

  useEffect(() => {
    let alive = true;
    Xtream.getSeriesInfo(item.seriesId).then(async (res) => {
      if (!alive) return;
      setInfo(res);
      const seasons = Object.keys(res?.episodes || {}).sort((a, b) => Number(a) - Number(b));
      // Default to the season you actually left off on, not always season 1 —
      // "Watch Season" reads this same last-episode record to resume the
      // right episode, so the season tab shown should agree with it.
      const last = await Store.getLastEpisode(item.seriesId);
      if (!alive) return;
      setHasResume(!!last);
      if (last && seasons.includes(String(last.season))) setSeason(String(last.season));
      else if (seasons.length) setSeason(seasons[0]);
      setLoading(false);
    }).catch(() => setLoading(false));
    (async () => {
      const favs = await Store.favs();
      if (alive) setIsFav(favs.some((f) => Store.idOf(f) === Store.idOf(item)));
    })();
    return () => { alive = false; };
  }, [item.seriesId]);

  async function toggleFav() { await Store.toggleFav(item); setIsFav((v) => !v); }

  // Watched-progress per episode of the displayed season (the thin gold bar
  // on each thumbnail). Re-reads on focus so the bar updates the moment you
  // come back from watching.
  useEffect(() => {
    if (!isFocused || !info) return;
    let alive = true;
    (async () => {
      const eps = info?.episodes?.[season] || [];
      const entries = await Promise.all(eps.map(async (ep) => {
        try {
          const r = await Store.getResume({ streamId: String(ep.id) });
          return r && r.dur ? [String(ep.id), Math.min(1, r.pos / r.dur)] : null;
        } catch (e) { return null; }
      }));
      if (alive) setEpProgress(Object.fromEntries(entries.filter(Boolean)));
    })();
    return () => { alive = false; };
  }, [season, info, isFocused]);

  // A resumable item needs a stable id for Store's resume key — `ep.id` is
  // Xtream's own unique episode id, so this doesn't collide across episodes
  // the way falling back to a (possibly repeated) title would.
  function episodeItem(ep) {
    return { streamId: String(ep.id), name: Xtream.episodeDisplayName(item.name, ep.title || t('episode') + ' ' + ep.episode_num), url: Xtream.buildEpisodeUrl(ep) };
  }

  // `sKey` = the season this episode belongs to. It must travel WITH the call:
  // "Watch Season" can resume an episode from a different season than the one
  // displayed, and the resume prompt shows exactly which season/episode it is.
  async function playEpisode(ep, sKey = season) {
    const epItem = episodeItem(ep);
    const resume = await Store.getResume(epItem);
    if (resume && resume.pos > 30) { setResumeAsk({ ep, epItem, resume, sKey }); return; }
    goPlayEpisode(ep, epItem, 0, sKey);
  }

  function goPlayEpisode(ep, epItem, startPosition, sKey = season) {
    setResumeAsk(null);
    // Remember this as the series' last-watched episode — this is what lets
    // "Watch Season" resume the right episode next time instead of always
    // restarting at episode 1.
    Store.setLastEpisode(item.seriesId, { ...ep, season: sKey });
    const seasonEps = info?.episodes?.[sKey] || [];
    const epIndex = seasonEps.findIndex((e) => String(e.id) === String(ep.id));
    navigation.navigate('Player', {
      url: epItem.url, name: epItem.name, kind: 'episode', item: epItem, startPosition,
      // Lets PlayerScreen offer "Play Next Episode" when this one finishes,
      // and keep offering it down the rest of the season without coming
      // back through this screen — see PlayerScreen's playToEnd handler.
      seriesEpisodes: seasonEps, seriesEpIndex: epIndex, seriesId: item.seriesId, seriesName: item.name, seriesSeason: sKey,
    });
  }

  // "Watch Season" used to always play episode 1 of the currently-selected
  // season — there was no record anywhere of which episode you'd actually
  // last watched. Now it looks up that record (across ALL seasons, not just
  // the one currently shown) and resumes there; only falls back to episode 1
  // when nothing has ever been watched.
  async function watchSeason() {
    const last = await Store.getLastEpisode(item.seriesId);
    if (last) {
      const lastSeasonKey = String(last.season);
      const seasonEps = info?.episodes?.[lastSeasonKey] || [];
      const ep = seasonEps.find((e) => String(e.id) === String(last.id));
      if (ep) {
        if (lastSeasonKey !== season) setSeason(lastSeasonKey);
        playEpisode(ep, lastSeasonKey);
        return;
      }
    }
    const eps = info?.episodes?.[season] || [];
    if (eps.length) playEpisode(eps[0]);
  }

  const meta = info?.info || {};
  const poster = meta.cover || item.logo;
  const backdrop = (meta.backdrop_path && meta.backdrop_path[0]) || meta.cover || item.logo;
  const seasons = Object.keys(info?.episodes || {}).sort((a, b) => Number(a) - Number(b));
  const episodes = info?.episodes?.[season] || [];
  const year = meta.releaseDate ? String(meta.releaseDate).slice(0, 4) : null;
  const trailerId = meta.youtube_trailer;
  const trailerUrl = trailerId
    ? (String(trailerId).includes('http') ? trailerId : `https://www.youtube.com/watch?v=${trailerId}`)
    : null;

  if (loading) {
    return (
      <View style={styles.center}>
        {backdrop ? <Image source={{ uri: backdrop }} blurRadius={18} style={StyleSheet.absoluteFill} /> : null}
        <View style={[StyleSheet.absoluteFill, styles.scrim]} />
        <ActivityIndicator color={COLORS.gold} size="large" />
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      {/* Full-bleed blurred backdrop */}
      {backdrop ? <Image source={{ uri: backdrop }} blurRadius={20} style={StyleSheet.absoluteFill} /> : null}
      <View style={[StyleSheet.absoluteFill, styles.scrim]} />

      <TVFocusable style={styles.back} onPress={() => navigation.goBack()}>
        <Text style={styles.backText}>← {t('back')}</Text>
      </TVFocusable>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.pageWrap}>
        {/* ── HERO ── */}
        <View style={styles.hero}>
          {poster ? <Image source={{ uri: poster }} style={styles.poster} /> : <View style={[styles.poster, styles.posterPh]}><Ionicons name="tv-outline" size={40} color={COLORS.muted} /></View>}

          <View style={styles.info}>
            <Text style={styles.title} numberOfLines={2}>{item.name}</Text>

            <View style={styles.metaRow}>
              {year ? <Text style={styles.metaChip}>{year}</Text> : null}
              {meta.genre ? <Text style={styles.metaChip} numberOfLines={1}>{meta.genre}</Text> : null}
            </View>

            {/* Actions come right after the meta chips — before cast/plot — so
                Watch Season is on-screen immediately on a short landscape
                phone instead of buried below a paragraph of description text. */}
            <View style={styles.actions}>
              <TVFocusable style={styles.playBtn} onPress={watchSeason} hasTVPreferredFocus nextFocusDown={firstSeasonHandle || undefined}>
                <Text style={styles.playBtnText}>▶  {hasResume ? t('resume') : t('watchSeason')}</Text>
              </TVFocusable>
              {trailerUrl ? (
                <TVFocusable style={styles.trailerBtn} onPress={() => Linking.openURL(trailerUrl)}>
                  <Text style={styles.trailerBtnText}>▶  {t('trailer')}</Text>
                </TVFocusable>
              ) : null}
              <TVFocusable style={styles.favBtn} onPress={toggleFav}>
                <Text style={styles.favBtnText}>{isFav ? '★' : '☆'}  {isFav ? t('unfavorite') : t('favorite')}</Text>
              </TVFocusable>
            </View>

            {/* Xtream's get_series_info carries director the same as get_vod_info
                does for movies — MovieDetailScreen already shows it, this screen
                simply never read the field. */}
            {meta.director ? <Text style={styles.crew}><Text style={styles.crewLabel}>{t('director')}: </Text>{meta.director}</Text> : null}
            {meta.cast ? <Text style={styles.crew}><Text style={styles.crewLabel}>{t('cast')}: </Text>{meta.cast}</Text> : null}
            {meta.rating ? <Stars rating={meta.rating} /> : null}

            {meta.plot ? <Text style={styles.plot} numberOfLines={5}>{meta.plot}</Text> : null}
          </View>
        </View>

        {/* ── SEASONS ── */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.seasonRow}>
          {seasons.map((s, i) => (
            <TVFocusable
              key={s}
              innerRef={i === 0 ? firstSeasonChipRef : undefined}
              style={[styles.seasonChip, season === s && styles.seasonChipActive]}
              focusScale={1}
              onPress={() => setSeason(s)}
            >
              <Text style={[styles.seasonText, season === s && styles.seasonTextActive]}>{t('season')} {s}</Text>
            </TVFocusable>
          ))}
        </ScrollView>

        {/* ── EPISODES (thumbnail + title + plot) ── */}
        <Text style={styles.epHeader}>{t('episodes')}</Text>
        {episodes.map((ep) => {
          const thumb = ep.info?.movie_image || ep.info?.cover_big || poster;
          const epPlot = ep.info?.plot;
          return (
            <TVFocusable key={String(ep.id)} style={styles.epRow} focusScale={1} activeOpacity={0.85} onPress={() => playEpisode(ep)}>
              <View style={styles.epThumbWrap}>
                {thumb
                  ? <Image source={{ uri: thumb }} style={styles.epThumb} resizeMethod="resize" fadeDuration={0} />
                  : <View style={[styles.epThumb, styles.posterPh]}><Ionicons name="film-outline" size={18} color={COLORS.muted} /></View>}
                <View style={styles.epNumBadge}><Text style={styles.epNum}>{ep.episode_num}</Text></View>
                {epProgress[String(ep.id)] ? (
                  <View style={styles.epProgressTrack}>
                    <View style={[styles.epProgressFill, { width: `${Math.round(epProgress[String(ep.id)] * 100)}%` }]} />
                  </View>
                ) : null}
              </View>
              <View style={styles.epInfo}>
                <Text style={styles.epTitle} numberOfLines={1}>{ep.title || `${t('episode')} ${ep.episode_num}`}</Text>
                {epPlot ? <Text style={styles.epPlot} numberOfLines={IS_TV ? 2 : 3}>{epPlot}</Text> : null}
              </View>
              <Text style={styles.epPlay}>▶</Text>
            </TVFocusable>
          );
        })}
        {episodes.length === 0 ? <Text style={styles.empty}>{t('nothingHere')}</Text> : null}
        </View>
      </ScrollView>

      <ResumeModal
        visible={!!resumeAsk}
        t={t}
        label={resumeAsk ? `${t('season')} ${resumeAsk.sKey} · ${t('episode')} ${resumeAsk.ep.episode_num}` : null}
        pos={resumeAsk?.resume?.pos}
        dur={resumeAsk?.resume?.dur}
        onResume={() => resumeAsk && goPlayEpisode(resumeAsk.ep, resumeAsk.epItem, resumeAsk.resume.pos, resumeAsk.sKey)}
        onStartOver={() => resumeAsk && goPlayEpisode(resumeAsk.ep, resumeAsk.epItem, 0, resumeAsk.sKey)}
        onCancel={() => setResumeAsk(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#0a1220' },
  center: { flex: 1, backgroundColor: '#0a1220', alignItems: 'center', justifyContent: 'center' },
  scrim: { backgroundColor: 'rgba(8,12,18,0.82)' },

  back: { position: 'absolute', top: 16, left: 18, zIndex: 5, backgroundColor: 'rgba(0,0,0,0.5)', borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 16 },
  backText: { color: '#fff', fontWeight: '700', fontSize: 14 },

  scroll: IS_TV ? { padding: 40, paddingTop: 70 } : { padding: 22, paddingTop: 64 },
  // Constrain everything (hero + episode list) to a centered readable column
  // on TV instead of stretching edge-to-edge across a 1920px-wide screen.
  pageWrap: IS_TV ? { width: '100%', maxWidth: 1040, alignSelf: 'center' } : null,
  hero: { flexDirection: 'row', gap: IS_TV ? 32 : 22 },
  poster: { width: IS_TV ? 200 : 160, height: IS_TV ? 296 : 236, borderRadius: 14, backgroundColor: COLORS.bg2 },
  posterPh: { alignItems: 'center', justifyContent: 'center' },
  info: { flex: 1, minWidth: 0 },
  title: { color: COLORS.text, fontSize: IS_TV ? 30 : 26, fontWeight: '900', lineHeight: IS_TV ? 34 : 30 },
  metaRow: { flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' },
  metaChip: { color: COLORS.text2, fontSize: IS_TV ? 13.5 : 12, fontWeight: '700', backgroundColor: 'rgba(255,255,255,0.07)', borderRadius: 999, paddingHorizontal: 11, paddingVertical: 4 },
  crew: { color: COLORS.text2, fontSize: IS_TV ? 14 : 12.5, marginTop: 12, lineHeight: IS_TV ? 20 : 18 },
  crewLabel: { color: COLORS.muted, fontWeight: '700' },
  starsRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10, gap: 2 },
  star: { fontSize: 16 },
  ratingNum: { color: COLORS.text2, fontSize: 13, fontWeight: '700', marginLeft: 8 },
  plot: { color: COLORS.text2, fontSize: IS_TV ? 15 : 13.5, lineHeight: IS_TV ? 22 : 20, marginTop: 12 },
  actions: { flexDirection: 'row', gap: 12, marginTop: 14, flexWrap: 'wrap' },
  playBtn: { backgroundColor: COLORS.gold, borderRadius: 12, paddingVertical: IS_TV ? 15 : 13, paddingHorizontal: IS_TV ? 30 : 26 },
  playBtnText: { color: '#201500', fontWeight: '900', fontSize: IS_TV ? 15 : 14 },
  trailerBtn: { backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)', borderRadius: 12, paddingVertical: IS_TV ? 15 : 13, paddingHorizontal: IS_TV ? 24 : 20 },
  trailerBtnText: { color: COLORS.text, fontWeight: '800', fontSize: IS_TV ? 14 : 13 },
  favBtn: { backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,192,31,0.3)', borderRadius: 12, paddingVertical: IS_TV ? 15 : 13, paddingHorizontal: IS_TV ? 24 : 20 },
  favBtnText: { color: COLORS.gold, fontWeight: '800', fontSize: 16 },

  seasonRow: { gap: 10, paddingVertical: 22, paddingHorizontal: 2 },
  seasonChip: { backgroundColor: 'rgba(23,44,72,0.7)', borderRadius: 999, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', paddingHorizontal: 18, paddingVertical: 9 },
  seasonChipActive: { backgroundColor: COLORS.gold, borderColor: 'transparent' },
  seasonText: { color: COLORS.text2, fontWeight: '700', fontSize: 13 },
  seasonTextActive: { color: '#201500' },

  epHeader: { color: COLORS.muted, fontSize: IS_TV ? 13 : 12, letterSpacing: 2, textTransform: 'uppercase', marginBottom: 12, fontWeight: '700' },
  epRow: {
    flexDirection: 'row', alignItems: 'center', gap: IS_TV ? 18 : 14, backgroundColor: 'rgba(13,19,32,0.7)',
    borderRadius: 12, borderWidth: 1, borderColor: COLORS.border, padding: IS_TV ? 14 : 10, marginBottom: 10,
    minHeight: IS_TV ? 108 : 94,
  },
  epThumbWrap: { width: IS_TV ? 170 : 130, height: IS_TV ? 96 : 74, borderRadius: 8, overflow: 'hidden', flexShrink: 0 },
  epThumb: { width: IS_TV ? 170 : 130, height: IS_TV ? 96 : 74, backgroundColor: COLORS.bg2 },
  epNumBadge: { position: 'absolute', top: 5, left: 5, backgroundColor: 'rgba(0,0,0,0.7)', borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  // Thin watched-progress bar along the bottom edge of the thumbnail.
  epProgressTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 4, backgroundColor: 'rgba(0,0,0,0.55)' },
  epProgressFill: { height: '100%', backgroundColor: COLORS.gold },
  epNum: { color: COLORS.gold, fontWeight: '800', fontSize: 12 },
  epInfo: { flex: 1, minWidth: 0 },
  epTitle: { color: COLORS.text, fontSize: IS_TV ? 16 : 14.5, fontWeight: '700' },
  epPlot: { color: COLORS.text2, fontSize: IS_TV ? 13 : 12, lineHeight: IS_TV ? 18 : 17, marginTop: 5 },
  epPlay: { color: COLORS.gold, fontSize: 18, fontWeight: '700', paddingHorizontal: 10, flexShrink: 0 },
  empty: { color: COLORS.muted, textAlign: 'center', marginTop: 20 },
});
