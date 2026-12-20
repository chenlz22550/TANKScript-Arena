import type { D1Database, Env } from '../env.d.ts';
import { constantTimeTokenEquals, getSigningSecret, hmacSha256Hex, sha256Hex } from './crypto';
import { isSecureRequest, parseCookies } from './http';

export const ANON_COOKIE_NAME = 'tank_anon';

export interface AnonIdentity {
  anonId: string;
  ipHash: string;
  setCookieHeader?: string;
}

export async function resolveAnonIdentity(request: Request, env: Env): Promise<AnonIdentity> {
  const secret = getSigningSecret(env) || 'tankscript-anon-dev-only';
  const rawCookie = parseCookies(request.headers.get('cookie')).get(ANON_COOKIE_NAME) ?? '';
  let anonId = '';
  let needsCookie = true;

  if (rawCookie.startsWith('v1.')) {
    const parts = rawCookie.split('.');
    if (parts.length === 3 && parts[1].length >= 16 && parts[1].length <= 64 && parts[2].length === 64) {
      const expectedSig = await hmacSha256Hex(secret, `v1.${parts[1]}`);
      if (await constantTimeTokenEquals(parts[2], expectedSig)) {
        anonId = parts[1];
        needsCookie = false;
      }
    }
  }

  let setCookieHeader: string | undefined;
  if (!anonId || needsCookie) {
    anonId = crypto.randomUUID().replace(/-/g, '');
    const sig = await hmacSha256Hex(secret, `v1.${anonId}`);
    const secure = isSecureRequest(request);
    setCookieHeader = [
      `${ANON_COOKIE_NAME}=v1.${anonId}.${sig}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=31536000',
      ...(secure ? ['Secure'] : []),
    ].join('; ');
  }

  const clientIp =
    request.headers.get('cf-connecting-ip')?.trim() ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    '';
  const ipHash = clientIp ? (await sha256Hex(`ip:${secret}:${clientIp}`)).slice(0, 24) : '';
  return { anonId, ipHash, setCookieHeader };
}

export async function hashFingerprint(raw: unknown, env: Env): Promise<string> {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 128);
  if (!trimmed) return '';
  const secret = getSigningSecret(env) || 'tankscript-anon-dev-only';
  return (await sha256Hex(`fp:${secret}:${trimmed}`)).slice(0, 24);
}

export async function isIdentityBlocked(
  db: D1Database,
  identities: Array<[string, string]>,
): Promise<boolean> {
  for (const [kind, value] of identities) {
    const blocked = await db
      .prepare('SELECT id FROM blocked_identities WHERE kind = ? AND value = ?')
      .bind(kind, value)
      .first<{ id: string }>();
    if (blocked) return true;
  }
  return false;
}
