import { supabase } from './supabaseClient';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STORAGE_PREFIX = 'easyhr_sa_2fa_';
const SUPABASE_BUCKET = 'avatars';

export interface SuperAdmin2FARecord {
  enabled: boolean;
  encryptedSecret?: string;
  iv?: string;
  salt?: string;
  verifierHash?: string;
  updatedAt: number;
}

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
};

const base64ToBytes = (b64: string): Uint8Array => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

export const base32Encode = (bytes: Uint8Array): string => {
  let bits = 0;
  let value = 0;
  let output = '';

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
};

export const base32Decode = (input: string): Uint8Array => {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return new Uint8Array(output);
};

/**
 * Generates a cryptographically random 160-bit (20-byte) Base32 TOTP secret
 * compatible with Google Authenticator.
 */
export const generateTotpSecret = (): string => {
  const bytes = new Uint8Array(20);
  window.crypto.getRandomValues(bytes);
  return base32Encode(bytes);
};

/**
 * Formats a Base32 secret in groups of 4 characters for easier manual entry.
 */
export const formatSecretForDisplay = (secret: string): string => {
  return secret.replace(/(.{4})/g, '$1 ').trim();
};

/**
 * Builds a standard otpauth:// URI for Google Authenticator QR code scanning.
 */
export const buildOtpAuthUri = (
  accountEmail: string,
  secret: string,
  issuer: string = 'Easy HR'
): string => {
  const cleanIssuer = issuer.trim() || 'Easy HR';
  const label = `${encodeURIComponent(cleanIssuer)}:${encodeURIComponent(accountEmail.trim().toLowerCase())}`;
  const params = new URLSearchParams({
    secret: secret.replace(/\s+/g, '').toUpperCase(),
    issuer: cleanIssuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${label}?${params.toString()}`;
};

/**
 * Computes an RFC 4226 / RFC 6238 6-digit TOTP code for a given counter.
 */
const computeTotpAtCounter = async (secretBytes: Uint8Array, counter: number): Promise<string> => {
  const counterBytes = new Uint8Array(8);
  let tmp = counter;
  for (let i = 7; i >= 0; i--) {
    counterBytes[i] = tmp & 0xff;
    tmp = Math.floor(tmp / 256);
  }

  const key = await window.crypto.subtle.importKey(
    'raw',
    secretBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );

  const signature = new Uint8Array(
    await window.crypto.subtle.sign('HMAC', key, counterBytes.buffer as ArrayBuffer)
  );

  const offset = signature[signature.length - 1] & 0x0f;
  const binary =
    ((signature[offset] & 0x7f) << 24) |
    ((signature[offset + 1] & 0xff) << 16) |
    ((signature[offset + 2] & 0xff) << 8) |
    (signature[offset + 3] & 0xff);

  const otp = (binary >>> 0) % 1_000_000;
  return String(otp).padStart(6, '0');
};

const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

/**
 * Verifies a 6-digit Google Authenticator TOTP code with +/- 1 step (30s) clock skew tolerance.
 */
export const verifyTotpCode = async (
  secretBase32: string,
  code: string,
  windowSteps: number = 1
): Promise<boolean> => {
  const sanitized = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(sanitized)) return false;

  const secretBytes = base32Decode(secretBase32);
  if (secretBytes.length === 0) return false;

  const currentCounter = Math.floor(Date.now() / 1000 / 30);
  let matched = false;

  for (let step = -windowSteps; step <= windowSteps; step++) {
    const candidate = await computeTotpAtCounter(secretBytes, currentCounter + step);
    if (constantTimeEqual(candidate, sanitized)) {
      matched = true;
    }
  }

  return matched;
};

/**
 * Returns remaining seconds in the current 30-second TOTP window.
 */
export const getTotpRemainingSeconds = (): number => {
  return 30 - (Math.floor(Date.now() / 1000) % 30);
};

// --- Key derivation & AES-GCM encryption for storing TOTP secret safely ---

const sha256Hex = async (text: string): Promise<string> => {
  const encoded = new TextEncoder().encode(text);
  const digest = await window.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
};

const deriveAesKey = async (password: string, salt: Uint8Array): Promise<CryptoKey> => {
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt.buffer as ArrayBuffer,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
};

const computeVerifierHash = async (email: string, password: string, salt: Uint8Array): Promise<string> => {
  return sha256Hex(`${email.trim().toLowerCase()}:${password}:${bytesToBase64(salt)}`);
};

export const encryptTotpSecret = async (
  email: string,
  password: string,
  secret: string
): Promise<SuperAdmin2FARecord> => {
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  window.crypto.getRandomValues(salt);
  window.crypto.getRandomValues(iv);

  const key = await deriveAesKey(password, salt);
  const cipherBuffer = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    key,
    new TextEncoder().encode(secret)
  );

  const verifierHash = await computeVerifierHash(email, password, salt);

  return {
    enabled: true,
    encryptedSecret: bytesToBase64(new Uint8Array(cipherBuffer)),
    iv: bytesToBase64(iv),
    salt: bytesToBase64(salt),
    verifierHash,
    updatedAt: Date.now(),
  };
};

export const decryptTotpSecret = async (
  record: SuperAdmin2FARecord,
  password: string
): Promise<string | null> => {
  if (!record.encryptedSecret || !record.iv || !record.salt) return null;
  try {
    const salt = base64ToBytes(record.salt);
    const iv = base64ToBytes(record.iv);
    const cipherBytes = base64ToBytes(record.encryptedSecret);
    const key = await deriveAesKey(password, salt);

    const plainBuffer = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
      key,
      cipherBytes.buffer as ArrayBuffer
    );

    return new TextDecoder().decode(plainBuffer);
  } catch {
    return null;
  }
};

export const verifyRecordPassword = async (
  record: SuperAdmin2FARecord,
  email: string,
  password: string
): Promise<boolean> => {
  if (!record.salt || !record.verifierHash) return false;
  const candidate = await computeVerifierHash(email, password, base64ToBytes(record.salt));
  return constantTimeEqual(candidate, record.verifierHash);
};

// --- Persistence (Supabase Storage + localStorage fallback) ---

const getStorageIdentifiers = async (email: string) => {
  const normalized = email.trim().toLowerCase();
  const hash = (await sha256Hex(`easyhr-sa-2fa:${normalized}`)).slice(0, 24);
  return {
    localKey: `${STORAGE_PREFIX}${hash}`,
    fileName: `sa_2fa_${hash}.json`,
    remotePath: `system/sa_2fa_${hash}.json`,
  };
};

export const getSuperAdmin2FARecord = async (email: string): Promise<SuperAdmin2FARecord | null> => {
  const { localKey, fileName, remotePath } = await getStorageIdentifiers(email);

  let localRecord: SuperAdmin2FARecord | null = null;
  try {
    const cached = localStorage.getItem(localKey);
    if (cached) {
      localRecord = JSON.parse(cached) as SuperAdmin2FARecord;
    }
  } catch {
    localRecord = null;
  }

  let remoteRecord: SuperAdmin2FARecord | null = null;
  if (supabase) {
    try {
      const { data: listed } = await supabase.storage
        .from(SUPABASE_BUCKET)
        .list('system', { search: fileName });

      const exists = Array.isArray(listed) && listed.some((item: any) => item.name === fileName);
      if (exists) {
        const { data: blob, error } = await supabase.storage
          .from(SUPABASE_BUCKET)
          .download(remotePath);

        if (!error && blob) {
          const text = await blob.text();
          remoteRecord = JSON.parse(text) as SuperAdmin2FARecord;
        }
      }
    } catch {
      // Fallback gracefully to localStorage
    }
  }

  if (remoteRecord && (!localRecord || remoteRecord.updatedAt >= localRecord.updatedAt)) {
    try {
      localStorage.setItem(localKey, JSON.stringify(remoteRecord));
    } catch {
      // Ignore storage quota errors
    }
    return remoteRecord;
  }

  return localRecord;
};

export const saveSuperAdmin2FARecord = async (
  email: string,
  record: SuperAdmin2FARecord
): Promise<void> => {
  const { localKey, remotePath } = await getStorageIdentifiers(email);

  localStorage.setItem(localKey, JSON.stringify(record));

  if (supabase) {
    try {
      const json = JSON.stringify(record);
      const blob = new Blob([json], { type: 'application/json' });
      const file = new File([blob], remotePath.split('/').pop() || 'sa_2fa.json', {
        type: 'application/json',
      });
      await supabase.storage
        .from(SUPABASE_BUCKET)
        .upload(remotePath, file, { upsert: true, cacheControl: '0' });
    } catch (err) {
      console.warn('Could not sync Super Admin 2FA config to Supabase storage:', err);
    }
  }
};
