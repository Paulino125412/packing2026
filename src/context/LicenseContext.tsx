import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from 'react';
import { doc, onSnapshot, setDoc, Timestamp } from 'firebase/firestore';
import { onAuthStateChanged, sendEmailVerification } from 'firebase/auth';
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
  syncError: string | null;
  isEmailVerified: boolean;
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
  sendOwnerVerificationEmail: () => Promise<void>;
  refreshOwnerVerification: () => Promise<boolean>;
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

function formatLicenseWriteError(err: any, isEmailVerifiedNow: boolean): Error {
  if (err?.code === 'permission-denied' || String(err?.message || '').toLowerCase().includes('insufficient permissions')) {
    if (!isEmailVerifiedNow) {
      return new Error(
        `Tu correo (${LICENSE_OWNER_EMAIL}) aún no figura como verificado en Firebase Auth (email_verified = false). Envía el enlace de verificación desde el botón superior, confírmalo en tu correo y luego pulsa "Ya verifiqué mi correo".`
      );
    }
    return new Error(
      'Permisos insuficientes en Firestore para escribir system/license. Publica el archivo firestore.rules actualizado en Firebase Console > Firestore Database > Reglas (o ejecuta "firebase deploy --only firestore:rules").'
    );
  }
  return err instanceof Error ? err : new Error(String(err || 'Error escribiendo system/license'));
}

export function LicenseProvider({ children }: { children: React.ReactNode }) {
  const { currentUser } = useAuth();
  const [rawLicense, setRawLicense] = useState<Record<string, any> | null>(null);
  const [hasLicenseDoc, setHasLicenseDoc] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isEmailVerified, setIsEmailVerified] = useState<boolean>(() => Boolean(auth.currentUser?.emailVerified));
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastNotifiedTriggerRef = React.useRef<string | null>(null);

  const userEmail = (currentUser?.email || '').trim().toLowerCase();
  const isOwner = userEmail === LICENSE_OWNER_EMAIL;

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setIsEmailVerified(Boolean(fbUser?.emailVerified));
    });
    return () => unsub();
  }, []);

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
      setSyncError(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setSyncError(null);
    const licenseRef = doc(db, 'system', 'license');
    const unsub = onSnapshot(
      licenseRef,
      (snap) => {
        setSyncError(null);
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
        setSyncError(err?.code || err?.message || 'permission-denied');
        setIsLoading(false);
      }
    );

    return () => {
      try {
        unsub();
      } catch {}
    };
  }, [currentUser?.id, currentUser?.email]);

  // Trigger server-side staged email alert (max 1 per stage/cycle) when entering <=7d, grace, or expired
  useEffect(() => {
    if (!currentUser || getLocalMode() || !hasLicenseDoc || !rawLicense) return;
    const validUntil = parseTimestampToDate(rawLicense.validUntil);
    if (!validUntil) return;

    const validMs = validUntil.getTime();
    const graceDaysVal =
      typeof rawLicense.graceDays === 'number' && rawLicense.graceDays >= 0
        ? rawLicense.graceDays
        : DEFAULT_GRACE_DAYS;
    const diffMs = validMs - nowMs;
    const graceEndsMs = validMs + graceDaysVal * MS_PER_DAY;

    let stage: string | null = null;
    if (diffMs > 0 && diffMs <= 7 * MS_PER_DAY) stage = 'upcoming_7d';
    else if (diffMs <= 0 && nowMs <= graceEndsMs) stage = 'grace_or_due';
    else if (nowMs > graceEndsMs) stage = 'expired_readonly';

    if (!stage) return;

    const cycleKey = `${validUntil.toISOString().slice(0, 10)}__${stage}`;
    const alreadyInDoc =
      rawLicense.alertsSent &&
      typeof rawLicense.alertsSent === 'object' &&
      typeof rawLicense.alertsSent[cycleKey] === 'string';

    if (alreadyInDoc || lastNotifiedTriggerRef.current === cycleKey) return;
    lastNotifiedTriggerRef.current = cycleKey;

    let cancelled = false;
    (async () => {
      try {
        const fbUser = auth.currentUser;
        if (!fbUser) return;
        const idToken = await fbUser.getIdToken();
        if (cancelled) return;
        await fetch('/api/license/check-notify', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json'
          }
        });
      } catch {
        // Silent best-effort check; avoids interrupting normal app flow
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentUser?.id, hasLicenseDoc, rawLicense, nowMs]);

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

  const sendOwnerVerificationEmail = useCallback(async () => {
    if (!isOwner || !auth.currentUser) {
      throw new Error('Debes iniciar sesión con la cuenta del propietario.');
    }
    await sendEmailVerification(auth.currentUser);
  }, [isOwner]);

  const refreshOwnerVerification = useCallback(async () => {
    if (!auth.currentUser) return false;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    const verified = Boolean(auth.currentUser.emailVerified);
    setIsEmailVerified(verified);
    return verified;
  }, []);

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

      try {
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
      } catch (err: any) {
        throw formatLicenseWriteError(err, Boolean(auth.currentUser?.emailVerified));
      }

      setSyncError(null);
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

      try {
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
      } catch (err: any) {
        throw formatLicenseWriteError(err, Boolean(auth.currentUser?.emailVerified));
      }

      setSyncError(null);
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

      try {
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
      } catch (err: any) {
        throw formatLicenseWriteError(err, Boolean(auth.currentUser?.emailVerified));
      }

      setSyncError(null);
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
    syncError,
    isEmailVerified,
    isOwner,
    isReadOnly,
    readOnlyMessage,
    sendOwnerVerificationEmail,
    refreshOwnerVerification,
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
