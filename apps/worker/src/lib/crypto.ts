import type { Env } from '../env.d.ts';

export function hexEncode(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return hexEncode(digest);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return hexEncode(sig);
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export async function importDerivedHmacKey(secret: string, purpose: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.digest('SHA-256', encoder.encode(`${purpose}:${secret}`));
  return crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signPayload(payload: object, secret: string, purpose: string): Promise<string> {
  const encoder = new TextEncoder();
  const body = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const key = await importDerivedHmacKey(secret, purpose);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  return `${body}.${base64UrlEncode(sig)}`;
}

export async function verifySignedPayload<T>(token: string, secret: string, purpose: string): Promise<T | null> {
  if (!token || !secret) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const sigStr = token.slice(dot + 1);
  const sigBytes = base64UrlDecode(sigStr);
  if (!sigBytes) return null;
  const key = await importDerivedHmacKey(secret, purpose);
  const ok = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(body));
  if (!ok) return null;
  const bodyBytes = base64UrlDecode(body);
  if (!bodyBytes) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bodyBytes)) as T;
  } catch {
    return null;
  }
}

function timingSafeEqualBuffers(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(a, b);
  }
  const viewA = new Uint8Array(a);
  const viewB = new Uint8Array(b);
  if (viewA.byteLength !== viewB.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < viewA.byteLength; i += 1) {
    diff |= viewA[i] ^ viewB[i];
  }
  return diff === 0;
}

export async function constantTimeTokenEquals(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return timingSafeEqualBuffers(a, b);
}

export function getSigningSecret(env: Env): string {
  return (env.ANON_COOKIE_SECRET ?? env.ADMIN_TOKEN ?? '').trim();
}
