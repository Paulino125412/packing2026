import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from 'react';
import { doc, onSnapshot, setDoc, Timestamp } from 'firebase/firestore';
import { db, auth, getLocalMode } from '../firebase';
import { useAuth } from './AuthContext';
import { LicenseState } from '../types';

export const LICENSE_OWNER_EMAIL = 'paulcalebfs123@gmail.com';
const DEFAULT_GRACE_DAYS = 7;
const MS_PER_DAY = 86400000;

interface LicenseContextValue {
  licenseState: LicenseState;
  enforced: boolean;
  hasLicenseDoc: boolean;
  isLoading: boolean;
  startDate: Date | null;
  validUntil: Date | null;
  graceDays: number;
  contactInfo: string;
  daysRemaining: number | null;
  graceDaysRemaining: number | null;
  graceEndsAt: Date | null;
  isOwner: boolean;
  isReadOnly: boolean;
  readOnlyMessage: string;
  updatedAt: string | null;
  updatedBy: string | null;
  extendLicenseBy30Days: (options?: {
    graceDays?: number;
    contactInfo?: string;
    enforced?: boolean;
  }) => Promise<Date>;
  toggleEnforced: (nextEnforced: boolean) => Promise<void>;
  saveLicenseConfig: (params: {
    enforced: boolean;
    validUntil: Date;
    graceDays: number;
    contactInfo: string;
  }) => Promise<void>;
}

const LicenseContext = createContext<LicenseContextValue | undefined>(undefined);

function parseTimestampToDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value.toDate === 'function') {
    const d = value.toDate();
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value.seconds === 'number') {
    const d = new Date(value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function LicenseProvider({ children }: { children: React.ReactNode }) {
  const { currentUser } = useAuth();
  const [rawLicense, setRawLicense] = useState<Record<string, any> | null>(null);
  const [hasLicenseDoc, setHasLicenseDoc] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const userEmail = (currentUser?.email || '').trim().toLowerCase();
  const isOwner = userEmail === LICENSE_OWNER_EMAIL;

  // Keep clock fresh every minute so expiration or grace transitions happen automatically
  useEffect(() => {
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!currentUser || getLocalMode()) {
      setRawLicense(null);
      setHasLicenseDoc(false);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    const licenseRef = doc(db, 'system', 'license');
    const unsub = onSnapshot(
      licenseRef,
      (snap) => {
        if (snap.exists()) {
          setHasLicenseDoc(true);
          setRawLicense(snap.data() || {});
        } else {
          setHasLicenseDoc(false);
          setRawLicense(null);
        }
        setNowMs(Date.now());
        setIsLoading(false);
      },
      (err: any) => {
        console.warn('Error observando system/license:', err?.code || err?.message || err);
        setIsLoading(false);
      }
    );

    return () => {
      try {
        unsub();
      } catch {}
    };
  }, [currentUser?.id, currentUser?.email]);

  const computed = useMemo(() => {
    if (!hasLicenseDoc || !rawLicense) {
      return {
        licenseState: 'active' as LicenseState,
        enforced: false,
        startDate: null as Date | null,
        validUntil: null as Date | null,
        graceDays: DEFAULT_GRACE_DAYS,
        contactInfo: '',
        daysRemaining: null as number | null,
        graceDaysRemaining: null as number | null,
        graceEndsAt: null as Date | null,
        updatedAt: null as string | null,
        updatedBy: null as string | null
      };
    }

    const enforced = rawLicense.enforced === true;
    const startDate = parseTimestampToDate(rawLicense.startDate || rawLicense.createdAt);
    const validUntil = parseTimestampToDate(rawLicense.validUntil);
    const graceDays =
      typeof rawLicense.graceDays === 'number' && rawLicense.graceDays >= 0
        ? rawLicense.graceDays
        : DEFAULT_GRACE_DAYS;
    const contactInfo = typeof rawLicense.contactInfo === 'string' ? rawLicense.contactInfo : '';
    const updatedAt = typeof rawLicense.updatedAt === 'string' ? rawLicense.updatedAt : null;
    const updatedBy = typeof rawLicense.updatedBy === 'string' ? rawLicense.updatedBy : null;

    const validUntilMs = validUntil ? validUntil.getTime() : null;
    const graceEndsMs = validUntilMs !== null ? validUntilMs + graceDays * MS_PER_DAY : null;
    const graceEndsAt = graceEndsMs !== null ? new Date(graceEndsMs) : null;

    // Si enforced === false, la licencia siempre se considera vigente y nunca bloquea ni entra en solo lectura
    if (!enforced) {
      const daysRemaining =
        validUntilMs !== null ? Math.ceil((validUntilMs - nowMs) / MS_PER_DAY) : null;
      return {
        licenseState: 'active' as LicenseState,
        enforced: false,
        startDate,
        validUntil,
        graceDays,
        contactInfo,
        daysRemaining,
        graceDaysRemaining: graceDays,
        graceEndsAt,
        updatedAt,
        updatedBy
      };
    }

    if (validUntilMs === null) {
      return {
        licenseState: 'readonly' as LicenseState,
        enforced: true,
        startDate,
        validUntil: null,
        graceDays,
        contactInfo,
        daysRemaining: 0,
        graceDaysRemaining: 0,
        graceEndsAt: null,
        updatedAt,
        updatedBy
      };
    }

    if (nowMs <= validUntilMs) {
      const remainingMs = validUntilMs - nowMs;
      const daysRemaining = Math.max(0, Math.ceil(remainingMs / MS_PER_DAY));
      return {
        licenseState: 'active' as LicenseState,
        enforced: true,
        startDate,
        validUntil,
        graceDays,
        contactInfo,
        daysRemaining,
        graceDaysRemaining: graceDays,
        graceEndsAt,
        updatedAt,
        updatedBy
      };
    }

    if (graceEndsMs !== null && nowMs <= graceEndsMs) {
      const graceRemMs = graceEndsMs - nowMs;
      const graceDaysRemaining = Math.max(1, Math.ceil(graceRemMs / MS_PER_DAY));
      return {
        licenseState: 'grace' as LicenseState,
        enforced: true,
        startDate,
        validUntil,
        graceDays,
        contactInfo,
        daysRemaining: 0,
        graceDaysRemaining,
        graceEndsAt,
        updatedAt,
        updatedBy
      };
    }

    return {
      licenseState: 'readonly' as LicenseState,
      enforced: true,
      startDate,
      validUntil,
      graceDays,
      contactInfo,
      daysRemaining: 0,
      graceDaysRemaining: 0,
      graceEndsAt,
      updatedAt,
      updatedBy
    };
  }, [hasLicenseDoc, rawLicense, nowMs]);

  const extendLicenseBy30Days = useCallback(
    async (options?: { graceDays?: number; contactInfo?: string; enforced?: boolean }) => {
      if (!isOwner) {
        throw new Error('Solo el propietario del sistema puede extender la licencia.');
      }
      if (!auth.currentUser || (auth.currentUser.email || '').trim().toLowerCase() !== LICENSE_OWNER_EMAIL) {
        throw new Error('Debes iniciar sesión con la cuenta verificada del propietario en Firebase.');
      }

      // Suma exactamente 30 días a la fecha de vencimiento original (o a hoy solo si no existía validUntil)
      const baseMs = computed.validUntil ? computed.validUntil.getTime() : Date.now();
      const nextValidUntil = new Date(baseMs + 30 * MS_PER_DAY);

      const graceDaysValue =
        typeof options?.graceDays === 'number' && options.graceDays >= 0
          ? options.graceDays
          : computed.graceDays;
      const contactInfoValue =
        typeof options?.contactInfo === 'string' ? options.contactInfo : computed.contactInfo;
      const enforcedValue =
        typeof options?.enforced === 'boolean' ? options.enforced : computed.enforced;

      await setDoc(
        doc(db, 'system', 'license'),
        {
          enforced: enforcedValue,
          validUntil: Timestamp.fromDate(nextValidUntil),
          graceDays: graceDaysValue,
          contactInfo: contactInfoValue,
          updatedAt: new Date().toISOString(),
          updatedBy: LICENSE_OWNER_EMAIL
        },
        { merge: true }
      );

      setNowMs(Date.now());
      return nextValidUntil;
    },
    [isOwner, computed.validUntil, computed.graceDays, computed.contactInfo, computed.enforced]
  );

  const toggleEnforced = useCallback(
    async (nextEnforced: boolean) => {
      if (!isOwner) {
        throw new Error('Solo el propietario del sistema puede cambiar el modo de aplicación (enforced).');
      }
      if (!auth.currentUser || (auth.currentUser.email || '').trim().toLowerCase() !== LICENSE_OWNER_EMAIL) {
        throw new Error('Debes iniciar sesión con la cuenta verificada del propietario en Firebase.');
      }

      const targetValidUntil = computed.validUntil || new Date(Date.now() + 30 * MS_PER_DAY);

      await setDoc(
        doc(db, 'system', 'license'),
        {
          enforced: Boolean(nextEnforced),
          validUntil: Timestamp.fromDate(targetValidUntil),
          graceDays: computed.graceDays,
          contactInfo: computed.contactInfo,
          updatedAt: new Date().toISOString(),
          updatedBy: LICENSE_OWNER_EMAIL
        },
        { merge: true }
      );

      setNowMs(Date.now());
    },
    [isOwner, computed.validUntil, computed.graceDays, computed.contactInfo]
  );

  const saveLicenseConfig = useCallback(
    async ({
      enforced,
      validUntil,
      graceDays,
      contactInfo
    }: {
      enforced: boolean;
      validUntil: Date;
      graceDays: number;
      contactInfo: string;
    }) => {
      if (!isOwner) {
        throw new Error('Solo el propietario del sistema puede modificar la licencia.');
      }
      if (!auth.currentUser || (auth.currentUser.email || '').trim().toLowerCase() !== LICENSE_OWNER_EMAIL) {
        throw new Error('Debes iniciar sesión con la cuenta verificada del propietario en Firebase.');
      }
      if (Number.isNaN(validUntil.getTime())) {
        throw new Error('La fecha de vigencia ingresada no es válida.');
      }
      const safeGraceDays =
        Number.isFinite(graceDays) && graceDays >= 0 ? Math.floor(graceDays) : DEFAULT_GRACE_DAYS;

      await setDoc(
        doc(db, 'system', 'license'),
        {
          enforced: Boolean(enforced),
          validUntil: Timestamp.fromDate(validUntil),
          graceDays: safeGraceDays,
          contactInfo: contactInfo.trim(),
          updatedAt: new Date().toISOString(),
          updatedBy: LICENSE_OWNER_EMAIL
        },
        { merge: true }
      );

      setNowMs(Date.now());
    },
    [isOwner]
  );

  const isReadOnly = computed.enforced && computed.licenseState === 'readonly' && !isOwner;
  const readOnlyMessage = computed.contactInfo
    ? `Licencia vencida (modo solo lectura). Contacta para renovar: ${computed.contactInfo}`
    : 'Licencia vencida (modo solo lectura). Solo se permite consultar, imprimir y exportar.';

  const value: LicenseContextValue = {
    ...computed,
    hasLicenseDoc,
    isLoading,
    isOwner,
    isReadOnly,
    readOnlyMessage,
    extendLicenseBy30Days,
    toggleEnforced,
    saveLicenseConfig
  };

  return <LicenseContext.Provider value={value}>{children}</LicenseContext.Provider>;
}

export function useLicense(): LicenseContextValue {
  const ctx = useContext(LicenseContext);
  if (!ctx) {
    throw new Error('useLicense must be used within a LicenseProvider');
  }
  return ctx;
}
