import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  CalendarPlus,
  Clock,
  Save,
  CheckCircle2,
  AlertTriangle,
  Lock,
  PhoneCall,
  Info,
  MailCheck,
  RefreshCw,
  Mail,
  Send
} from 'lucide-react';
import { auth } from '../firebase';
import { useLicense, LICENSE_OWNER_EMAIL } from '../context/LicenseContext';
import { useToast } from '../context/ToastContext';
import AlertBanner from './AlertBanner';

function toLocalDateTimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export default function LicenseManager() {
  const toast = useToast();
  const {
    licenseState,
    enforced,
    hasLicenseDoc,
    syncError,
    isEmailVerified,
    validUntil,
    graceDays,
    contactInfo,
    daysRemaining,
    graceDaysRemaining,
    graceEndsAt,
    isOwner,
    updatedAt,
    updatedBy,
    sendOwnerVerificationEmail,
    refreshOwnerVerification,
    extendLicenseBy30Days,
    toggleEnforced,
    saveLicenseConfig
  } = useLicense();

  const [enforcedInput, setEnforcedInput] = useState<boolean>(enforced);
  const [graceDaysInput, setGraceDaysInput] = useState<number>(graceDays);
  const [contactInfoInput, setContactInfoInput] = useState<string>(contactInfo);
  const [validUntilInput, setValidUntilInput] = useState<string>(() => {
    const base = validUntil || new Date(Date.now() + 30 * 86400000);
    return toLocalDateTimeInputValue(base);
  });
  const [saving, setSaving] = useState(false);
  const [extending, setExtending] = useState(false);
  const [togglingEnforced, setTogglingEnforced] = useState(false);
  const [sendingVerify, setSendingVerify] = useState(false);
  const [refreshingVerify, setRefreshingVerify] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [notifyStatus, setNotifyStatus] = useState<{
    recipientEmail: string;
    providerConfigured: boolean;
    provider: string | null;
    alertsSent: Record<string, string>;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setEnforcedInput(enforced);
    setGraceDaysInput(graceDays);
    setContactInfoInput(contactInfo);
    if (validUntil) {
      setValidUntilInput(toLocalDateTimeInputValue(validUntil));
    }
  }, [enforced, graceDays, contactInfo, validUntil]);

  const loadNotifyStatus = async () => {
    try {
      const fbUser = auth.currentUser;
      if (!fbUser || !isOwner || !isEmailVerified) return;
      const idToken = await fbUser.getIdToken();
      const resp = await fetch('/api/license/notify-status', {
        headers: { Authorization: `Bearer ${idToken}` }
      });
      if (!resp.ok) return;
      const data = await resp.json();
      if (data?.success) {
        setNotifyStatus({
          recipientEmail: data.recipientEmail || LICENSE_OWNER_EMAIL,
          providerConfigured: Boolean(data.providerConfigured),
          provider: data.provider || null,
          alertsSent: data.alertsSent || {}
        });
      }
    } catch {
      // Ignore silent status load error
    }
  };

  useEffect(() => {
    loadNotifyStatus();
  }, [isOwner, isEmailVerified]);

  const handleSendTestEmail = async () => {
    setSendingTestEmail(true);
    setErrorMsg(null);
    try {
      const fbUser = auth.currentUser;
      if (!fbUser) {
        throw new Error('Debes iniciar sesión con tu cuenta propietaria.');
      }
      const idToken = await fbUser.getIdToken();
      const resp = await fetch('/api/license/test-email', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json'
        }
      });
      const data = await resp.json();
      if (!resp.ok || !data?.success) {
        throw new Error(data?.error || 'No se pudo enviar el correo de prueba.');
      }
      toast.success(data.message || `Correo de prueba enviado a ${LICENSE_OWNER_EMAIL}.`, {
        title: 'Correo de Prueba Enviado'
      });
      loadNotifyStatus();
    } catch (err: any) {
      const msg = err?.message || 'Error enviando correo de prueba.';
      setErrorMsg(msg);
      toast.error(msg, { title: 'Envío de Correo' });
    } finally {
      setSendingTestEmail(false);
    }
  };

  if (!isOwner) {
    return (
      <div className="max-w-xl mx-auto mt-10 bg-app-surface border border-red-300 dark:border-red-900/50 rounded-xl p-6 text-center space-y-3 shadow-xs">
        <div className="w-12 h-12 rounded-full bg-red-500/10 text-red-500 mx-auto flex items-center justify-center">
          <Lock size={22} />
        </div>
        <h2 className="text-sm font-bold text-app-text uppercase tracking-wider">Acceso Restringido</h2>
        <p className="text-xs text-app-text/70">
          Solo la cuenta propietaria del sistema puede visualizar o administrar la licencia de uso.
        </p>
      </div>
    );
  }

  const handleSendVerification = async () => {
    setSendingVerify(true);
    try {
      await sendOwnerVerificationEmail();
      toast.success(
        `Se envió un correo de verificación a ${LICENSE_OWNER_EMAIL}. Abre el enlace y luego presiona "Ya verifiqué mi correo".`,
        { title: 'Correo Enviado' }
      );
    } catch (err: any) {
      toast.error(err?.message || 'No se pudo enviar el correo de verificación.', { title: 'Error de Verificación' });
    } finally {
      setSendingVerify(false);
    }
  };

  const handleRefreshVerification = async () => {
    setRefreshingVerify(true);
    try {
      const ok = await refreshOwnerVerification();
      if (ok) {
        setErrorMsg(null);
        toast.success('Correo dueño verificado correctamente en la sesión actual.', { title: 'Verificación Confirmada' });
      } else {
        toast.warning('El correo aún figura sin verificar en Firebase Auth. Revisa tu bandeja o spam.', {
          title: 'Aún Sin Verificar'
        });
      }
    } catch (err: any) {
      toast.error(err?.message || 'No se pudo recargar el estado de verificación.', { title: 'Error' });
    } finally {
      setRefreshingVerify(false);
    }
  };

  const handleToggleEnforced = async () => {
    const nextEnforced = !enforced;
    setTogglingEnforced(true);
    setErrorMsg(null);
    try {
      await toggleEnforced(nextEnforced);
      setEnforcedInput(nextEnforced);
      toast.success(
        nextEnforced
          ? 'Control estricto activado (enforced = true). Se aplicará la fecha de vencimiento, gracia y modo solo lectura.'
          : 'Control estricto desactivado (enforced = false). La empresa solo verá un aviso informativo discreto sin bloqueos.',
        { title: nextEnforced ? 'Bloqueo de Licencia Activado' : 'Modo Informativo Activado' }
      );
    } catch (err: any) {
      const msg = err?.message || 'No se pudo actualizar el estado de enforced en Firestore.';
      setErrorMsg(msg);
      toast.error(msg, { title: 'Error al Cambiar Estado' });
    } finally {
      setTogglingEnforced(false);
    }
  };

  const handleExtend30Days = async () => {
    setExtending(true);
    setErrorMsg(null);
    try {
      const nextDate = await extendLicenseBy30Days({
        graceDays: graceDaysInput,
        contactInfo: contactInfoInput,
        enforced: enforcedInput
      });
      setValidUntilInput(toLocalDateTimeInputValue(nextDate));
      toast.success(
        `Licencia extendida +30 días desde la fecha original. Nuevo vencimiento: ${nextDate.toLocaleString('es-PE')}.`,
        { title: 'Licencia Extendida' }
      );
    } catch (err: any) {
      const msg = err?.message || 'No se pudo extender la licencia en Firestore.';
      setErrorMsg(msg);
      toast.error(msg, { title: 'Error al Extender Licencia' });
    } finally {
      setExtending(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const parsedDate = new Date(validUntilInput);
      if (Number.isNaN(parsedDate.getTime())) {
        throw new Error('La fecha y hora de vencimiento ingresada no es válida.');
      }
      await saveLicenseConfig({
        enforced: enforcedInput,
        validUntil: parsedDate,
        graceDays: Number(graceDaysInput),
        contactInfo: contactInfoInput
      });
      toast.success('Configuración de licencia guardada en system/license.', {
        title: 'Licencia Actualizada'
      });
    } catch (err: any) {
      const msg = err?.message || 'No se pudo guardar la configuración de licencia.';
      setErrorMsg(msg);
      toast.error(msg, { title: 'Error de Licencia' });
    } finally {
      setSaving(false);
    }
  };

  const statusMeta = syncError === 'permission-denied'
    ? {
        label: 'Reglas de Firestore pendientes de publicar',
        badgeClass: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30',
        icon: <ShieldAlert size={18} className="text-red-500" />,
        description:
          'Firestore rechazó leer system/license porque las reglas desplegadas en producción aún no contienen la regla match /system/license.'
      }
    : !hasLicenseDoc
    ? {
        label: 'Sin configurar (Vigente sin bloqueos)',
        badgeClass: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30',
        icon: <ShieldCheck size={18} className="text-sky-500" />,
        description:
          'El documento system/license aún no existe en Firestore. El sistema funciona sin bloqueos hasta que lo crees.'
      }
    : !enforced
    ? {
        label: 'Modo Informativo (enforced = false)',
        badgeClass: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30',
        icon: <Info size={18} className="text-blue-500" />,
        description:
          'La licencia nunca bloquea ni entra en solo lectura. Los usuarios solo ven un mensaje informativo discreto y cerrable.'
      }
    : licenseState === 'active'
    ? {
        label: 'Vigente (enforced = true)',
        badgeClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
        icon: <CheckCircle2 size={18} className="text-emerald-500" />,
        description:
          daysRemaining !== null
            ? `Quedan ${daysRemaining} día(s) de vigencia normal antes de entrar en período de gracia.`
            : 'Licencia activa y exigible.'
      }
    : licenseState === 'grace'
    ? {
        label: 'En Período de Gracia',
        badgeClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
        icon: <AlertTriangle size={18} className="text-amber-500" />,
        description: `La vigencia venció, pero todas las operaciones siguen funcionando durante ${graceDaysRemaining ?? graceDays} día(s) más de gracia.`
      }
    : {
        label: 'Vencida — Solo Lectura',
        badgeClass: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30',
        icon: <ShieldAlert size={18} className="text-red-500" />,
        description:
          'La empresa solo puede consultar, imprimir y exportar. Todas las escrituras están bloqueadas en reglas, servidor y botones (tu cuenta dueño sigue exenta).'
      };

  // Siempre sumar 30 días sobre la fecha original de vencimiento (no a la fecha de hoy)
  const previewExtendedDate = new Date((validUntil ? validUntil.getTime() : Date.now()) + 30 * 86400000);

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      {/* Header */}
      <div className="bg-app-surface border border-app-border rounded-xl p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
            <ShieldCheck size={22} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-bold text-app-text">Control de Licencia de Uso</h2>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/30 font-bold">
                Exclusivo Dueño
              </span>
            </div>
            <p className="text-xs text-app-text/60 mt-0.5">
              Administra el interruptor <span className="font-mono">enforced</span>, la vigencia, días de gracia y datos de contacto en{' '}
              <span className="font-mono">system/license</span>.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleExtend30Days}
          disabled={extending || saving || togglingEnforced}
          id="btn-extend-license-30d"
          className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition shadow-sm cursor-pointer disabled:opacity-50"
        >
          <CalendarPlus size={15} />
          {extending ? 'Extendiendo...' : 'Extender 30 días'}
        </button>
      </div>

      {/* Email Verification Alert if owner token has email_verified == false */}
      {!isEmailVerified && (
        <AlertBanner
          type="warning"
          id="license-unverified-owner-banner"
          title="Tu correo dueño aún no está verificado en Firebase Auth"
          message={
            <div className="space-y-2">
              <p>
                Las reglas de seguridad (<span className="font-mono">isOwnerEmail()</span>) exigen{' '}
                <span className="font-mono">email_verified == true</span> para modificar{' '}
                <span className="font-mono">system/license</span>. Como iniciaste sesión con correo/contraseña, verifica tu cuenta primero.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleSendVerification}
                  disabled={sendingVerify}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <MailCheck size={13} />
                  {sendingVerify ? 'Enviando...' : 'Enviar correo de verificación'}
                </button>
                <button
                  type="button"
                  onClick={handleRefreshVerification}
                  disabled={refreshingVerify}
                  className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={13} className={refreshingVerify ? 'animate-spin' : ''} />
                  {refreshingVerify ? 'Comprobando...' : 'Ya verifiqué mi correo'}
                </button>
              </div>
            </div>
          }
        />
      )}

      {/* Sync Permission Alert when deployed rules don't include system/license yet */}
      {syncError === 'permission-denied' && (
        <AlertBanner
          type="warning"
          id="license-rules-not-deployed-banner"
          title="Falta publicar firestore.rules en Firebase"
          message={
            <p>
              El proyecto real de Firebase todavía tiene reglas anteriores que no incluyen{' '}
              <span className="font-mono">match /system/license</span>. Publica el archivo{' '}
              <span className="font-mono">firestore.rules</span> en{' '}
              <strong>Firebase Console &rarr; Firestore Database &rarr; Reglas</strong> (base{' '}
              <span className="font-mono">ai-studio-remixpackinglist-393e19a7-b257-4d39-9f22-eb21be62160c</span>) o ejecuta{' '}
              <span className="font-mono">firebase deploy --only firestore:rules</span>.
            </p>
          }
        />
      )}

      {errorMsg && (
        <AlertBanner type="error" title="Error de Licencia" message={errorMsg} onClose={() => setErrorMsg(null)} />
      )}

      {/* Enforced Switch Bar */}
      <div className="bg-app-surface border border-app-border rounded-xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5 max-w-2xl">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-app-text uppercase tracking-wider">
              Aplicación de Bloqueo (enforced)
            </span>
            <span
              className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                enforced
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                  : 'bg-slate-500/10 text-app-text/70 border-app-border'
              }`}
            >
              {enforced ? 'ACTIVADO (true)' : 'DESACTIVADO (false)'}
            </span>
          </div>
          <p className="text-xs text-app-text/65 leading-relaxed">
            {enforced
              ? 'Al vencer validUntil se mostrará aviso de gracia y luego se activará el modo solo lectura en reglas, servidor y botones.'
              : 'Mientras esté desactivado, la licencia nunca bloquea ni restringe escrituras aunque validUntil sea pasado.'}
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={enforced}
          id="toggle-license-enforced"
          onClick={handleToggleEnforced}
          disabled={togglingEnforced || saving || extending}
          className={`relative inline-flex h-7 w-14 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
            enforced
              ? 'bg-emerald-600 border-emerald-700'
              : 'bg-slate-300 dark:bg-slate-700 border-slate-400 dark:border-slate-600'
          }`}
          title={enforced ? 'Desactivar bloqueo por licencia' : 'Activar bloqueo por licencia'}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
              enforced ? 'translate-x-8' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* Status Overview */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-app-surface border border-app-border rounded-xl p-4 space-y-2 shadow-xs">
          <div className="text-[11px] font-bold text-app-text/55 uppercase tracking-wider flex items-center gap-1.5">
            {statusMeta.icon}
            <span>Estado Actual</span>
          </div>
          <div>
            <span className={`inline-block text-xs font-bold px-2.5 py-1 rounded-md border ${statusMeta.badgeClass}`}>
              {statusMeta.label}
            </span>
          </div>
          <p className="text-xs text-app-text/70 leading-relaxed">{statusMeta.description}</p>
        </div>

        <div className="bg-app-surface border border-app-border rounded-xl p-4 space-y-1.5 shadow-xs">
          <div className="text-[11px] font-bold text-app-text/55 uppercase tracking-wider flex items-center gap-1.5">
            <Clock size={15} className="text-app-primary" />
            <span>Vigencia (validUntil)</span>
          </div>
          <div className="text-sm font-bold font-mono text-app-text">
            {validUntil ? validUntil.toLocaleString('es-PE') : 'No definido'}
          </div>
          <div className="text-[11px] text-app-text/60">
            Fin de gracia:{' '}
            <span className="font-mono font-semibold">
              {graceEndsAt ? graceEndsAt.toLocaleString('es-PE') : `(+${graceDays} días tras vencer)`}
            </span>
          </div>
          <div className="text-[11px] text-app-text/55 pt-1">
            Con &ldquo;Extender 30 días&rdquo; pasaría a:{' '}
            <span className="font-mono text-indigo-600 dark:text-indigo-400 font-semibold">
              {previewExtendedDate.toLocaleDateString('es-PE')}
            </span>
          </div>
        </div>

        <div className="bg-app-surface border border-app-border rounded-xl p-4 space-y-1.5 shadow-xs">
          <div className="text-[11px] font-bold text-app-text/55 uppercase tracking-wider flex items-center gap-1.5">
            <PhoneCall size={15} className="text-app-secondary" />
            <span>Auditoría del Documento</span>
          </div>
          <div className="text-xs text-app-text/80">
            Días de gracia configurados: <strong className="font-mono">{graceDays}</strong> (defecto: 7)
          </div>
          <div className="text-[11px] text-app-text/60">
            Última actualización:{' '}
            <span className="font-mono">{updatedAt ? new Date(updatedAt).toLocaleString('es-PE') : 'Nunca'}</span>
          </div>
          {updatedBy && (
            <div className="text-[11px] text-app-text/60 truncate">
              Por: <span className="font-mono">{updatedBy}</span>
            </div>
          )}
        </div>
      </div>

      {/* Edit Configuration Form */}
      <form
        onSubmit={handleSaveConfig}
        className="bg-app-surface border border-app-border rounded-xl p-5 shadow-xs space-y-4"
      >
        <div className="border-b border-app-border pb-3">
          <h3 className="text-xs font-bold text-app-text uppercase tracking-wider">
            Parámetros de system/license
          </h3>
          <p className="text-[11px] text-app-text/60 mt-0.5">
            Puedes guardar directamente para crear el documento si aún no existe o actualizar los datos visibles para el cliente.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-app-text/80 mb-1.5">
              Válido hasta (validUntil) *
            </label>
            <input
              type="datetime-local"
              required
              value={validUntilInput}
              onChange={(e) => setValidUntilInput(e.target.value)}
              className="w-full px-3 py-2 border border-app-border rounded-lg bg-app-bg text-app-text text-xs font-mono focus:outline-hidden focus:ring-2 focus:ring-app-primary"
              id="input-license-valid-until"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-app-text/80 mb-1.5">
              Días de gracia tras vencimiento (graceDays) *
            </label>
            <input
              type="number"
              min={0}
              max={60}
              required
              value={graceDaysInput}
              onChange={(e) => setGraceDaysInput(Math.max(0, Number(e.target.value) || 0))}
              className="w-full px-3 py-2 border border-app-border rounded-lg bg-app-bg text-app-text text-xs font-mono focus:outline-hidden focus:ring-2 focus:ring-app-primary"
              id="input-license-grace-days"
            />
          </div>
        </div>

        <div className="flex items-center gap-2.5 pt-1">
          <input
            type="checkbox"
            id="checkbox-license-enforced"
            checked={enforcedInput}
            onChange={(e) => setEnforcedInput(e.target.checked)}
            className="h-4 w-4 rounded border-app-border text-app-primary focus:ring-app-primary cursor-pointer"
          />
          <label htmlFor="checkbox-license-enforced" className="text-xs font-semibold text-app-text cursor-pointer">
            Exigir vencimiento y bloqueo de solo lectura (<span className="font-mono">enforced</span>)
          </label>
        </div>

        <div>
          <label className="block text-xs font-bold text-app-text/80 mb-1.5">
            Información de contacto y pago (contactInfo)
          </label>
          <textarea
            rows={3}
            value={contactInfoInput}
            onChange={(e) => setContactInfoInput(e.target.value)}
            placeholder="Ej. Renueva tu licencia vía Yape/Plin 999-999-999 o BCP CTA 191-XXXXXXXX. Envía el comprobante al WhatsApp +51 999-999-999."
            className="w-full px-3 py-2 border border-app-border rounded-lg bg-app-bg text-app-text text-xs focus:outline-hidden focus:ring-2 focus:ring-app-primary"
            id="input-license-contact-info"
          />
          <p className="text-[11px] text-app-text/55 mt-1">
            Este texto aparecerá tanto en el aviso discreto (cuando enforced está desactivado) como en los avisos de vencimiento/solo lectura.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-app-border">
          <button
            type="submit"
            disabled={saving || extending || togglingEnforced}
            id="btn-save-license-config"
            className="px-5 py-2 bg-app-primary hover:bg-app-primary/90 text-white rounded-lg text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition shadow-xs cursor-pointer disabled:opacity-50"
          >
            <Save size={14} />
            {saving ? 'Guardando...' : hasLicenseDoc ? 'Guardar Cambios' : 'Crear Documento system/license'}
          </button>
        </div>
      </form>

      {/* Email Stage Notifications Card */}
      <div className="bg-app-surface border border-app-border rounded-xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-app-border pb-3">
          <div className="flex items-start gap-2.5">
            <Mail size={18} className="text-app-primary mt-0.5 shrink-0" />
            <div>
              <h3 className="text-xs font-bold text-app-text uppercase tracking-wider">
                Notificaciones por Correo (Solo por Etapas)
              </h3>
              <p className="text-[11px] text-app-text/65 mt-0.5">
                Envía 1 correo único por etapa al destinatario principal{' '}
                <span className="font-mono font-semibold text-app-text">
                  {notifyStatus?.recipientEmail || LICENSE_OWNER_EMAIL}
                </span>
                , sin repetir envíos diarios.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSendTestEmail}
            disabled={sendingTestEmail || !isEmailVerified}
            id="btn-test-license-email"
            className="px-3.5 py-2 rounded-lg border border-app-border bg-app-bg hover:bg-app-surface text-app-text text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Send size={13} />
            {sendingTestEmail ? 'Enviando prueba...' : 'Enviar correo de prueba'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-app-bg/70 border border-app-border/70">
            <div className="font-semibold text-app-text">Etapa 1 · Aviso previo</div>
            <p className="text-[11px] text-app-text/65 mt-1">
              7 días o menos antes del vencimiento configurado (<span className="font-mono">validUntil</span>).
            </p>
          </div>
          <div className="p-3 rounded-lg bg-app-bg/70 border border-app-border/70">
            <div className="font-semibold text-app-text">Etapa 2 · Vencimiento / Gracia</div>
            <p className="text-[11px] text-app-text/65 mt-1">
              Al cumplirse la fecha de vencimiento (aviso para renovar o activar bloqueo).
            </p>
          </div>
          <div className="p-3 rounded-lg bg-app-bg/70 border border-app-border/70">
            <div className="font-semibold text-app-text">Etapa 3 · Expirada</div>
            <p className="text-[11px] text-app-text/65 mt-1">
              Al vencer los días de gracia (aviso para activar modo solo lectura o extender 30 días).
            </p>
          </div>
        </div>

        <div className="text-[11px] text-app-text/75 flex flex-wrap items-center justify-between gap-2 pt-1">
          <div>
            Estado del servicio de correo:{' '}
            {notifyStatus === null ? (
              <span className="font-mono text-app-text/60">Comprobando...</span>
            ) : notifyStatus.providerConfigured ? (
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                Configurado ({notifyStatus.provider})
              </span>
            ) : (
              <span className="font-semibold text-amber-600 dark:text-amber-400">
                Pendiente de credenciales en servidor (<span className="font-mono">GMAIL_USER</span> +{' '}
                <span className="font-mono">GMAIL_APP_PASSWORD</span> o <span className="font-mono">RESEND_API_KEY</span>)
              </span>
            )}
          </div>
          {notifyStatus && Object.keys(notifyStatus.alertsSent || {}).length > 0 && (
            <div className="font-mono tabular-nums text-[11px] text-app-text/60">
              Etapas enviadas registradas: {Object.keys(notifyStatus.alertsSent).length}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
