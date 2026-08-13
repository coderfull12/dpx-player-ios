import React, { useEffect, useState } from 'react';
import { View, Text, Image, ActivityIndicator, StyleSheet, ScrollView, Linking, BackHandler } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import TVFocusable from '../components/TVFocusable';
import ResumeModal from '../components/ResumeModal';
import { IS_TV } from '../tv';
import { COLORS } from '../config';
import { useI18n } from '../i18n';
import * as Xtream from '../xtream';
import * as Store from '../store';

/**
 * Xtream VOD info is inconsistent about how it reports runtime: some panels
 * send `duration_secs` (a number), others only send `duration` as a formatted
 * string like "01:32:00" or "1:32". Only reading `duration_secs` meant the
 * runtime silently vanished on any panel using the string form — this parses
 * that fallback too.
 */
function parseDurationMin(meta) {
  if (meta.duration_secs) return Math.round(meta.duration_secs / 60);
  if (typeof meta.duration === 'string' && meta.duration.includes(':')) {
    const parts = meta.duration.split(':').map(Number);
    if (parts.every((n) => !isNaN(n))) {
      const [h, m] = parts.length === 3 ? [parts[0], parts[1]] : [0, parts[0]];
      return h * 60 + m;
    }
  }
  return null;
}

/** ★★★☆☆ from a rating that may be /5 or /10 — same as SeriesDetailScreen. */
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

export default function MovieDetailScreen({ route, navigation }) {
  const { item } = route.params;
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState(null);
  const [isFav, setIsFav] = useState(false);
  const [resumeAsk, setResumeAsk] = useState(null); // resume record, while the prompt is open
  // Drives the Play button's LABEL (not the resume-prompt logic below, which
  // is unchanged) — "Resume" instead of "Play" whenever there's real saved
  // progress, so the button itself tells you what pressing it will do before
  // you even press it.
  const [hasResume, setHasResume] = useState(false);

  // Cancels the resume prompt on hardware back — this used to be RN
  // <Modal>'s own back-button interception via onRequestClose, lost when
  // ResumeModal moved to a plain overlay View.
  useEffect(() => {
    if (!resumeAsk) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setResumeAsk(null); return true; });
    return () => sub.remove();
  }, [resumeAsk]);

  useEffect(() => {
    let alive = true;
    Xtream.getVodInfo(item.streamId).then((res) => { if (alive) setInfo(res); }).catch(() => {}).finally(() => { if (alive) setLoading(false); });
    (async () => {
      const favs = await Store.favs();
      if (alive) setIsFav(favs.some((f) => Store.idOf(f) === Store.idOf(item)));
    })();
    (async () => {
      const resume = await Store.getResume(item);
      if (alive) setHasResume(!!(resume && resume.pos > 30));
    })();
    return () => { alive = false; };
  }, [item.streamId]);

  async function toggleFav() {
    await Store.toggleFav(item);
    setIsFav((v) => !v);
  }

  async function play() {
    const resume = await Store.getResume(item);
    if (resume && resume.pos > 30) { setResumeAsk(resume); return; }
    navigation.navigate('Player', { url: item.url, name: item.name, kind: 'movie', item });
  }

  function goPlay(startPosition) {
    setResumeAsk(null);
    navigation.navigate('Player', { url: item.url, name: item.name, kind: 'movie', item, startPosition });
  }

  const meta = info?.info || {};
  const poster = meta.movie_image || meta.cover_big || item.logo;
  const backdrop = (meta.backdrop_path && meta.backdrop_path[0]) || meta.movie_image || meta.cover_big || item.logo;
  const plot = meta.plot || meta.description;
  const cast = meta.cast;
  const director = meta.director;
  const genre = meta.genre;
  const year = meta.releasedate ? String(meta.releasedate).slice(0, 4) : null;
  const durationMin = parseDurationMin(meta);
  // Xtream sends either a bare YouTube video id or a full URL/embed link in
  // this field, inconsistently across panels — normalize both to a watch URL.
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
      {/* Full-bleed blurred backdrop — same treatment as SeriesDetailScreen */}
      {backdrop ? <Image source={{ uri: backdrop }} blurRadius={20} style={StyleSheet.absoluteFill} /> : null}
      <View style={[StyleSheet.absoluteFill, styles.scrim]} />

      <TVFocusable style={styles.back} onPress={() => navigation.goBack()}>
        <Text style={styles.backText}>← {t('back')}</Text>
      </TVFocusable>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.heroWrap}>
        <View style={styles.hero}>
          {poster ? <Image source={{ uri: poster }} style={styles.poster} /> : <View style={[styles.poster, styles.posterPh]}><Ionicons name="film-outline" size={40} color={COLORS.muted} /></View>}

          <View style={styles.info}>
            <Text style={styles.title} numberOfLines={2}>{item.name}</Text>

            <View style={styles.metaRow}>
              {year ? <Text style={styles.metaChip}>{year}</Text> : null}
              {genre ? <Text style={styles.metaChip} numberOfLines={1}>{genre}</Text> : null}
              {durationMin ? <Text style={styles.metaChip}>{durationMin} {t('min')}</Text> : null}
            </View>

            {/* Actions come right after the meta chips — before cast/plot — so
                Play is on-screen immediately on a short landscape phone
                instead of buried below a paragraph of description text. */}
            <View style={styles.actions}>
              <TVFocusable style={styles.playBtn} onPress={play} hasTVPreferredFocus>
                <Text style={styles.playBtnText}>▶  {hasResume ? t('resume') : t('playNow')}</Text>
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

            {director ? <Text style={styles.crew}><Text style={styles.crewLabel}>{t('director')}: </Text>{director}</Text> : null}
            {cast ? <Text style={styles.crew}><Text style={styles.crewLabel}>{t('cast')}: </Text>{cast}</Text> : null}
            {meta.rating ? <Stars rating={meta.rating} /> : null}

            {plot ? <Text style={styles.plot}>{plot}</Text> : null}
          </View>
        </View>
        </View>
      </ScrollView>

      <ResumeModal
        visible={!!resumeAsk}
        t={t}
        pos={resumeAsk?.pos}
        dur={resumeAsk?.dur}
        onResume={() => goPlay(resumeAsk?.pos)}
        onStartOver={() => goPlay(0)}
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

  scroll: IS_TV
    ? { flexGrow: 1, padding: 40, paddingTop: 70, paddingBottom: 50, justifyContent: 'center' }
    : { padding: 22, paddingTop: 64, paddingBottom: 40 },
  // On TV, constrain to a centered readable column instead of stretching
  // the info block edge-to-edge across a 1920px-wide screen.
  heroWrap: IS_TV ? { width: '100%', maxWidth: 980, alignSelf: 'center' } : null,
  hero: { flexDirection: 'row', gap: IS_TV ? 34 : 22 },
  poster: { width: IS_TV ? 220 : 170, height: IS_TV ? 324 : 250, borderRadius: 14, backgroundColor: COLORS.bg2 },
  posterPh: { alignItems: 'center', justifyContent: 'center' },

  info: { flex: 1, minWidth: 0 },
  title: { color: COLORS.text, fontSize: IS_TV ? 30 : 24, fontWeight: '900', lineHeight: IS_TV ? 34 : 28 },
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
  // Ghost style like Favorite, but a neutral border (not gold) so it reads as
  // a secondary action sitting between Play and Favorite, not competing with either.
  trailerBtn: { backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)', borderRadius: 12, paddingVertical: IS_TV ? 15 : 13, paddingHorizontal: IS_TV ? 24 : 20 },
  trailerBtnText: { color: COLORS.text, fontWeight: '800', fontSize: IS_TV ? 14 : 13 },
  favBtn: { backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,192,31,0.3)', borderRadius: 12, paddingVertical: IS_TV ? 15 : 13, paddingHorizontal: IS_TV ? 24 : 20 },
  favBtnText: { color: COLORS.gold, fontWeight: '800', fontSize: 16 },
});
