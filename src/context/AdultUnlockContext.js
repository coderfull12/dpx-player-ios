import React, { createContext, useContext, useRef, useState } from 'react';
import { usePin } from './PinContext';
import { useI18n } from '../i18n';
import { getParentalPin, hasCustomPin, categoryIsAdult, itemIsAdult } from '../parental';

const AdultUnlockContext = createContext(null);

export function AdultUnlockProvider({ children }) {
  const { askPin } = usePin();
  const { t } = useI18n();
  const [unlocked, setUnlocked] = useState(false);
  const noticeShown = useRef(false);

  async function unlockIfNeeded(rawCatOrNull) {
    if (unlocked) return true;
    if (!categoryIsAdult(rawCatOrNull)) return true;
    // Shown ONCE per session, folded into the PIN card itself as a small
    // banner — this used to be handed back to the caller and shown via a
    // separate Alert.alert() a moment later, a plain native dialog stacked on
    // top of the styled PIN card.
    let notice;
    if (!(await hasCustomPin()) && !noticeShown.current) {
      noticeShown.current = true;
      notice = t('pinDefaultNotice');
    }
    const pin = await getParentalPin();
    const entered = await askPin({ title: t('pinTitleUnlock'), sub: t('pinSubUnlock'), notice, validate: (p) => p === pin });
    if (!entered) return false;
    setUnlocked(true);
    return true;
  }

  // Re-lock adult content — called when the user LEAVES the Browse section.
  // Staying unlocked for the entire app session meant anyone picking up the
  // remote an hour later walked straight into adult categories; re-locking on
  // section exit keeps the unlock convenient while browsing but never lasting.
  function lock() { setUnlocked(false); }

  return (
    <AdultUnlockContext.Provider value={{ unlocked, unlockIfNeeded, lock, categoryIsAdult, itemIsAdult }}>
      {children}
    </AdultUnlockContext.Provider>
  );
}

export function useAdultUnlock() {
  const ctx = useContext(AdultUnlockContext);
  if (!ctx) throw new Error('useAdultUnlock must be used within AdultUnlockProvider');
  return ctx;
}
