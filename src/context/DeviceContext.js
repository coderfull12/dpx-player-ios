import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import * as api from '../api';
import { getDeviceMac } from '../device';
import { PORTAL_URL } from '../config';

/**
 * Real device name for registration — Android exposes brand/model through
 * Platform.constants (e.g. "samsung SM-T510", "Xiaomi MIBOX4"). Without this
 * the backend stored no name at all and every device showed as "Unknown" in
 * the portal/admin.
 */
function deviceDisplayName() {
  try {
    const c = Platform.constants || {};
    const name = [c.Brand, c.Model].filter(Boolean).join(' ').trim();
    return name || null;
  } catch (e) { return null; }
}

const DeviceContext = createContext(null);

export function DeviceProvider({ children }) {
  const [mac, setMac] = useState(null);
  const [status, setStatus] = useState(null); // 'trial' | 'active' | 'expired' | 'suspended'
  const [statusData, setStatusData] = useState(null);
  const [deviceKey, setDeviceKey] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const bootstrap = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const theMac = await getDeviceMac();
      setMac(theMac);
      const res = await api.registerDevice(theMac, deviceDisplayName());
      setStatus(res.status); setStatusData(res.data || null);
      if (res.device_key) setDeviceKey(res.device_key);
    } catch (e) {
      setError(e.error || 'Could not reach DPX.');
    } finally {
      setLoading(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const res = await api.checkDevice(mac);
      setStatus(res.status); setStatusData(res.data || null);
      if (res.device_key) setDeviceKey(res.device_key);
      return res;
    } catch (e) {
      setError(e.error || 'Refresh failed.');
      throw e;
    }
  }, [mac]);

  useEffect(() => { bootstrap(); }, [bootstrap]);

  // The portal login page pre-fills from `mac` and `key` query params — send
  // BOTH, so scanning the QR / opening the portal link lands the user on a
  // fully filled-in login (they only pass the captcha and press the button).
  const portalLoginUrl = `${PORTAL_URL}/portal/login?mac=${encodeURIComponent(mac || '')}${deviceKey ? `&key=${encodeURIComponent(deviceKey)}` : ''}`;

  // `bootstrap`/`refresh` are already useCallback-stable; the value object was
  // not, so every provider render handed consumers a new object and re-rendered
  // all of them. Memoised on the state it actually contains.
  const value = useMemo(
    () => ({ mac, status, statusData, deviceKey, loading, error, bootstrap, refresh, portal: PORTAL_URL, portalLoginUrl }),
    [mac, status, statusData, deviceKey, loading, error, bootstrap, refresh, portalLoginUrl]
  );

  return (
    <DeviceContext.Provider value={value}>
      {children}
    </DeviceContext.Provider>
  );
}

export function useDevice() {
  const ctx = useContext(DeviceContext);
  if (!ctx) throw new Error('useDevice must be used within DeviceProvider');
  return ctx;
}
