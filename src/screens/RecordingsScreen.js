import React, { useCallback, useState } from 'react';
import { View, Text, FlatList, StyleSheet } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { listRecordings, deleteRecording, shareRecording as shareRecordingUri } from 'expo-video';
import { COLORS } from '../config';
import { useI18n } from '../i18n';
import { IS_TV } from '../tv';
import LivingBackground from '../components/LivingBackground';
import TVFocusable from '../components/TVFocusable';

function fmtSize(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(0)} MB`;
}

function fmtDate(ms) {
  const d = new Date(ms);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Android-only screen: lists recordings saved via LivePlayerScreen's Record
 * button. Recordings live in the public Gallery (Movies/DPX Player — see
 * DpxRecordingFinisher in the expo-video patch), so they're viewable with
 * zero internet and zero DPX Player from any Gallery/Files app too; this
 * screen is just a convenient in-app shortcut to the same files. Play
 * reuses the existing VOD PlayerScreen pointed at the content:// URI; Share
 * uses expo-video's own native shareRecording (NOT expo-sharing — that
 * package only accepts file:// URIs and silently throws for the content://
 * URIs every recording actually has, which is why Share used to do nothing). */
export default function RecordingsScreen({ navigation }) {
  const { t } = useI18n();
  const [items, setItems] = useState([]);
  const [confirmId, setConfirmId] = useState(null);

  const reload = useCallback(() => {
    try { setItems(listRecordings() || []); } catch (e) { setItems([]); }
  }, []);

  useFocusEffect(useCallback(() => { reload(); setConfirmId(null); }, [reload]));

  function playRecording(rec) {
    navigation.navigate('Player', { url: rec.uri, name: rec.name, kind: 'vod' });
  }

  function shareRecording(rec) { shareRecordingUri(rec.uri); }

  function requestDelete(rec) { setConfirmId(rec.uri); }
  function cancelDelete() { setConfirmId(null); }
  function confirmDelete(rec) {
    deleteRecording(rec.uri);
    setConfirmId(null);
    reload();
  }

  function renderItem({ item }) {
    const confirming = confirmId === item.uri;
    return (
      <View style={styles.row}>
        <View style={styles.rowIcon}><Ionicons name="film-outline" size={16} color={COLORS.gold} /></View>
        <View style={styles.rowInfo}>
          <Text style={styles.rowName} numberOfLines={1}>{item.name}</Text>
          <Text style={styles.rowMeta}>{fmtDate(item.modifiedAt)} · {fmtSize(item.size)}</Text>
        </View>
        <View style={styles.rowActions}>
          <TVFocusable style={styles.actBtn} onPress={() => playRecording(item)} hitSlop={8}>
            <Ionicons name="play" size={16} color="#fff" />
          </TVFocusable>
          {/* Share sheet is a phone concept — TV boxes rarely have any app
              installed that can receive a shared video anyway. */}
          {!IS_TV ? (
            <TVFocusable style={styles.actBtn} onPress={() => shareRecording(item)} hitSlop={8}>
              <Ionicons name="share-outline" size={16} color="#fff" />
            </TVFocusable>
          ) : null}
          <TVFocusable style={styles.actBtn} onPress={() => requestDelete(item)} hitSlop={8}>
            <Ionicons name="trash-outline" size={16} color={COLORS.red} />
          </TVFocusable>
        </View>
        {/* Explicit Cancel/Delete pair instead of "press the same trash icon
            again" — that pattern used to render as the nonsensical
            "Delete recording? Delete?" (two different i18n strings glued
            together) and gave no way to back out except waiting or leaving
            the screen. */}
        {confirming ? (
          <View style={styles.confirmBox}>
            <Text style={styles.confirmTitle}>{t('deleteRecording')}</Text>
            <Text style={styles.confirmMsg}>{t('deleteRecordingMsg')}</Text>
            <View style={styles.confirmActions}>
              <TVFocusable style={styles.confirmCancelBtn} onPress={cancelDelete} focusScale={1}>
                <Text style={styles.confirmCancelText}>{t('cancel')}</Text>
              </TVFocusable>
              <TVFocusable style={styles.confirmDeleteBtn} onPress={() => confirmDelete(item)} focusScale={1} hasTVPreferredFocus>
                <Text style={styles.confirmDeleteText}>{t('delete')}</Text>
              </TVFocusable>
            </View>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <LivingBackground />
      <View style={styles.header}>
        <TVFocusable style={styles.back} onPress={() => navigation.goBack()} hasTVPreferredFocus>
          <Text style={styles.backText}>← {t('back')}</Text>
        </TVFocusable>
        <Text style={styles.title}>{t('myRecordings')}</Text>
        <View style={styles.headerSpacer} />
      </View>

      {items.length === 0 ? (
        <View style={styles.empty}>
          <Ionicons name="film-outline" size={40} color={COLORS.muted} />
          <Text style={styles.emptyText}>{t('noRecordings')}</Text>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(it) => it.uri}
          renderItem={renderItem}
          contentContainerStyle={styles.listPad}
          showsVerticalScrollIndicator={false}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: COLORS.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: IS_TV ? 30 : 50, paddingBottom: 16 },
  back: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: 'rgba(255,255,255,.06)' },
  backText: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  title: { flex: 1, textAlign: 'center', color: COLORS.text, fontSize: 18, fontWeight: '800' },
  headerSpacer: { width: 70 },
  listPad: { paddingHorizontal: 16, paddingBottom: 30 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: 'rgba(255,255,255,.04)',
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 14, padding: 14, marginBottom: 10, flexWrap: 'wrap',
  },
  rowIcon: { width: 34, height: 34, borderRadius: 9, backgroundColor: 'rgba(255,192,31,.12)', alignItems: 'center', justifyContent: 'center' },
  rowInfo: { flex: 1, minWidth: 120 },
  rowName: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  rowMeta: { color: COLORS.muted, fontSize: 12, marginTop: 2 },
  rowActions: { flexDirection: 'row', gap: 8 },
  actBtn: { width: 34, height: 34, borderRadius: 9, backgroundColor: 'rgba(255,255,255,.08)', alignItems: 'center', justifyContent: 'center' },
  confirmBox: {
    width: '100%', marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: 'rgba(240,82,75,.25)',
  },
  confirmTitle: { color: COLORS.text, fontSize: 13, fontWeight: '800' },
  confirmMsg: { color: COLORS.muted, fontSize: 12, marginTop: 3 },
  confirmActions: { flexDirection: 'row', gap: 10, marginTop: 10 },
  confirmCancelBtn: {
    paddingVertical: 8, paddingHorizontal: 16, borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,.14)',
  },
  confirmCancelText: { color: COLORS.text, fontSize: 12.5, fontWeight: '700' },
  confirmDeleteBtn: { paddingVertical: 8, paddingHorizontal: 16, borderRadius: 8, backgroundColor: COLORS.red },
  confirmDeleteText: { color: '#fff', fontSize: 12.5, fontWeight: '800' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingBottom: 60 },
  emptyText: { color: COLORS.muted, fontSize: 14 },
});
