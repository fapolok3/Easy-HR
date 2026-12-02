import React, { useState, useEffect } from 'react';
import { Card, Input, Button, Badge } from './UI';
import { OtpInput } from './OtpInput';
import { useSession } from '../App';
import { toast } from 'sonner';
import QRCode from 'qrcode';
import {
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Copy,
  Check,
  RefreshCw,
  Lock,
  Smartphone,
} from 'lucide-react';
import {
  SuperAdmin2FARecord,
  getSuperAdmin2FARecord,
  saveSuperAdmin2FARecord,
  generateTotpSecret,
  buildOtpAuthUri,
  formatSecretForDisplay,
  encryptTotpSecret,
  decryptTotpSecret,
  verifyRecordPassword,
  verifyTotpCode,
  getTotpRemainingSeconds,
} from '../services/totp';

export const SuperAdminSecurity: React.FC = () => {
  const { session, systemName } = useSession();
  const adminEmail = session?.userEmail || '';

  const [record, setRecord] = useState<SuperAdmin2FARecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'idle' | 'password-check' | 'setup-qr' | 'disable-confirm'>('idle');

  const [confirmPassword, setConfirmPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [pendingSecret, setPendingSecret] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [remainingSec, setRemainingSec] = useState(getTotpRemainingSeconds());

  const load2FAStatus = async () => {
    if (!adminEmail) return;
    setLoading(true);
    try {
      const rec = await getSuperAdmin2FARecord(adminEmail);
      setRecord(rec);
    } catch (err) {
      console.error('Failed to load Super Admin 2FA status:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load2FAStatus();
  }, [adminEmail]);

  useEffect(() => {
    if (mode !== 'setup-qr' && mode !== 'disable-confirm') return;
    setRemainingSec(getTotpRemainingSeconds());
    const interval = setInterval(() => {
      setRemainingSec(getTotpRemainingSeconds());
    }, 1000);
    return () => clearInterval(interval);
  }, [mode]);

  const resetFlow = () => {
    setMode('idle');
    setConfirmPassword('');
    setOtpCode('');
    setPendingSecret('');
    setQrDataUrl('');
    setCopiedSecret(false);
  };

  const handleStartSetup = () => {
    setConfirmPassword('');
    setOtpCode('');
    setMode('password-check');
  };

  const handlePasswordConfirmedForSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmPassword) {
      toast.error('Please enter your Super Admin password.');
      return;
    }

    setSubmitting(true);
    try {
      if (record?.verifierHash) {
        const validPw = await verifyRecordPassword(record, adminEmail, confirmPassword);
        if (!validPw) {
          toast.error('Incorrect password. Please try again.');
          return;
        }
      }

      const secret = generateTotpSecret();
      const uri = buildOtpAuthUri(adminEmail, secret, systemName || 'Easy HR');
      const dataUrl = await QRCode.toDataURL(uri, {
        width: 220,
        margin: 2,
        color: { dark: '#0F172A', light: '#FFFFFF' },
      });

      setPendingSecret(secret);
      setQrDataUrl(dataUrl);
      setOtpCode('');
      setMode('setup-qr');
    } catch (err) {
      console.error(err);
      toast.error('Failed to generate authenticator QR code.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyAndSaveSetup = async (codeOverride?: string) => {
    const code = (codeOverride ?? otpCode).replace(/\s+/g, '');
    if (submitting || code.length !== 6) return;

    setSubmitting(true);
    try {
      const valid = await verifyTotpCode(pendingSecret, code);
      if (!valid) {
        setOtpCode('');
        toast.error('Invalid 6-digit code', {
          description: 'Please enter the latest 6-digit code shown in Google Authenticator.',
        });
        return;
      }

      const newRecord = await encryptTotpSecret(adminEmail, confirmPassword, pendingSecret);
      await saveSuperAdmin2FARecord(adminEmail, newRecord);
      setRecord(newRecord);
      resetFlow();
      toast.success('Google Authenticator 2FA Enabled!', {
        description: 'Your Super Admin login is now protected with two-factor authentication.',
      });
    } catch (err) {
      console.error(err);
      toast.error('Failed to save 2FA configuration.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisable2FA = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!record || !record.enabled || submitting) return;

    if (!confirmPassword) {
      toast.error('Please enter your Super Admin password.');
      return;
    }
    if (otpCode.length !== 6) {
      toast.error('Please enter the 6-digit code from Google Authenticator.');
      return;
    }

    setSubmitting(true);
    try {
      const decryptedSecret = await decryptTotpSecret(record, confirmPassword);
      if (!decryptedSecret) {
        toast.error('Incorrect password.');
        return;
      }

      const validOtp = await verifyTotpCode(decryptedSecret, otpCode);
      if (!validOtp) {
        setOtpCode('');
        toast.error('Invalid Google Authenticator code.');
        return;
      }

      const disabledRecord: SuperAdmin2FARecord = {
        enabled: false,
        salt: record.salt,
        verifierHash: record.verifierHash,
        updatedAt: Date.now(),
      };
      await saveSuperAdmin2FARecord(adminEmail, disabledRecord);
      setRecord(disabledRecord);
      resetFlow();
      toast.success('Two-Factor Authentication Disabled');
    } catch (err) {
      console.error(err);
      toast.error('Failed to disable 2FA.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopySecret = async () => {
    if (!pendingSecret) return;
    try {
      await navigator.clipboard.writeText(pendingSecret);
      setCopiedSecret(true);
      toast.success('Setup key copied to clipboard');
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      toast.error('Unable to copy key automatically');
    }
  };

  const isEnabled = Boolean(record?.enabled);

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <Card className="p-6 md:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-6">
          <div className="flex items-start gap-4">
            <div
              className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border ${
                isEnabled
                  ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-500'
                  : 'bg-amber-500/10 border-amber-500/20 text-amber-500'
              }`}
            >
              {isEnabled ? <ShieldCheck className="w-6 h-6" /> : <ShieldAlert className="w-6 h-6" />}
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-lg font-black uppercase tracking-wider text-text">
                  Google Authenticator (2FA)
                </h2>
                {loading ? (
                  <Badge variant="default">Checking...</Badge>
                ) : isEnabled ? (
                  <Badge variant="success">Active</Badge>
                ) : record && !record.enabled ? (
                  <Badge variant="warning">Disabled</Badge>
                ) : (
                  <Badge variant="warning">Setup Required on Next Login</Badge>
                )}
              </div>
              <p className="text-xs text-textMuted font-semibold mt-1">
                Account: <span className="text-text font-bold">{adminEmail}</span>
                {record?.updatedAt && (
                  <span className="ml-3">
                    • Last updated: {new Date(record.updatedAt).toLocaleString()}
                  </span>
                )}
              </p>
            </div>
          </div>

          {mode === 'idle' && !loading && (
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={handleStartSetup}
                className="uppercase font-black text-xs tracking-wider px-5 h-10 bg-primary hover:bg-primary/90 text-white"
              >
                <RefreshCw className="w-3.5 h-3.5 mr-2" />
                {isEnabled ? 'Reconfigure Authenticator' : 'Setup & Enable 2FA'}
              </Button>
              {isEnabled && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setConfirmPassword('');
                    setOtpCode('');
                    setMode('disable-confirm');
                  }}
                  className="uppercase font-black text-xs tracking-wider px-4 h-10 text-red-500 border border-red-500/20 hover:bg-red-500/10"
                >
                  Disable 2FA
                </Button>
              )}
            </div>
          )}
        </div>

        {mode === 'idle' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 rounded-xl bg-surfaceHighlight/50 border border-border space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-text">
                <Smartphone className="w-4 h-4 text-primary" />
                Step 1: Authenticator App
              </div>
              <p className="text-xs text-textMuted leading-relaxed">
                Install Google Authenticator on Android or iOS to generate 6-digit time-based codes.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-surfaceHighlight/50 border border-border space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-text">
                <Lock className="w-4 h-4 text-emerald-500" />
                Step 2: Encrypted Protection
              </div>
              <p className="text-xs text-textMuted leading-relaxed">
                Your secret key is AES-GCM encrypted with your password and never stored in plaintext.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-surfaceHighlight/50 border border-border space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-text">
                <ShieldCheck className="w-4 h-4 text-indigo-500" />
                Step 3: Verified Login
              </div>
              <p className="text-xs text-textMuted leading-relaxed">
                Every Super Admin sign-in requires both password and your live 6-digit Google Authenticator code.
              </p>
            </div>
          </div>
        )}

        {mode === 'password-check' && (
          <form onSubmit={handlePasswordConfirmedForSetup} className="max-w-md space-y-4 p-5 rounded-2xl bg-surfaceHighlight/40 border border-border">
            <h3 className="text-sm font-black uppercase tracking-wider text-text">
              Confirm Super Admin Password
            </h3>
            <p className="text-xs text-textMuted">
              Enter your current Super Admin password to generate a new Google Authenticator QR code.
            </p>
            <Input
              label="Super Admin Password"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Enter your password"
              required
            />
            <div className="flex gap-2 pt-2">
              <Button type="submit" disabled={submitting} className="uppercase font-black text-xs tracking-wider px-5">
                {submitting ? 'Verifying...' : 'Generate QR Code'}
              </Button>
              <Button type="button" variant="ghost" onClick={resetFlow} disabled={submitting}>
                Cancel
              </Button>
            </div>
          </form>
        )}

        {mode === 'setup-qr' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-5 rounded-2xl bg-surfaceHighlight/40 border border-border items-center">
            <div className="flex flex-col items-center gap-3 p-4 rounded-2xl bg-white border border-slate-200">
              {qrDataUrl && (
                <img
                  src={qrDataUrl}
                  alt="Google Authenticator Setup QR Code"
                  className="w-44 h-44 rounded-xl"
                />
              )}
              <div className="w-full space-y-1.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 text-center flex items-center justify-center gap-1">
                  <KeyRound className="w-3 h-3" /> Manual Setup Key
                </p>
                <div className="flex items-center justify-between gap-2 bg-slate-100 border border-slate-200 rounded-xl px-3 py-2">
                  <code className="text-[11px] font-mono font-bold text-slate-800 tracking-wider break-all select-all">
                    {formatSecretForDisplay(pendingSecret)}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopySecret}
                    className="p-1.5 rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-blue-600 shrink-0 cursor-pointer"
                    title="Copy setup key"
                  >
                    {copiedSecret ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleVerifyAndSaveSetup();
              }}
              className="space-y-4"
            >
              <div>
                <h3 className="text-sm font-black uppercase tracking-wider text-text">
                  Scan & Verify Code
                </h3>
                <p className="text-xs text-textMuted mt-1 leading-relaxed">
                  Open Google Authenticator, scan the QR code, and enter the 6-digit code to activate.
                </p>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-textMuted">
                    6-Digit Verification Code
                  </label>
                  <span className="text-[10px] font-bold text-primary">
                    Refreshes in {remainingSec}s
                  </span>
                </div>
                <OtpInput
                  value={otpCode}
                  onChange={setOtpCode}
                  onComplete={(completed) => handleVerifyAndSaveSetup(completed)}
                  disabled={submitting}
                  variant="theme"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <Button
                  type="submit"
                  disabled={submitting || otpCode.length !== 6}
                  className="uppercase font-black text-xs tracking-wider px-6 bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  {submitting ? 'Activating...' : 'Verify & Activate'}
                </Button>
                <Button type="button" variant="ghost" onClick={resetFlow} disabled={submitting}>
                  Cancel
                </Button>
              </div>
            </form>
          </div>
        )}

        {mode === 'disable-confirm' && (
          <form onSubmit={handleDisable2FA} className="max-w-md space-y-4 p-5 rounded-2xl bg-red-500/5 border border-red-500/20">
            <h3 className="text-sm font-black uppercase tracking-wider text-red-500">
              Disable Google Authenticator 2FA
            </h3>
            <p className="text-xs text-textMuted">
              Confirm your Super Admin password and enter your current 6-digit authenticator code to disable 2FA.
            </p>
            <Input
              label="Super Admin Password"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Enter your password"
              required
            />
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-bold uppercase tracking-wider text-textMuted">
                  Current 6-Digit Code
                </label>
                <span className="text-[10px] font-bold text-primary">
                  Refreshes in {remainingSec}s
                </span>
              </div>
              <OtpInput
                value={otpCode}
                onChange={setOtpCode}
                disabled={submitting}
                variant="theme"
              />
            </div>
            <div className="flex gap-2 pt-2">
              <Button
                type="submit"
                disabled={submitting || otpCode.length !== 6}
                className="uppercase font-black text-xs tracking-wider px-5 bg-red-600 hover:bg-red-700 text-white"
              >
                {submitting ? 'Disabling...' : 'Confirm Disable'}
              </Button>
              <Button type="button" variant="ghost" onClick={resetFlow} disabled={submitting}>
                Cancel
              </Button>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
};
