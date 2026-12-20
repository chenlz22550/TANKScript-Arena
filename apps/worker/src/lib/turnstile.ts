import type { Env } from '../env.d.ts';
import { HttpError } from './http';

export const TURNSTILE_ACTION = 'leaderboard_submit';

export async function verifyTurnstile(token: string, request: Request, env: Env): Promise<boolean> {
  const secret = (env.TURNSTILE_SECRET ?? '').trim();
  if (!secret) return true;
  const allowedHosts = new Set(
    (env.TURNSTILE_HOSTNAMES ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  if (allowedHosts.size === 0) allowedHosts.add(new URL(request.url).hostname.toLowerCase());
  if (!token || token.length > 2048) {
    throw new HttpError('请先完成人机安全验证后再提交', 403);
  }
  const remoteIp = request.headers.get('cf-connecting-ip') ?? '';
  const form = new URLSearchParams({
    secret,
    response: token,
    ...(remoteIp ? { remoteip: remoteIp } : {}),
  });
  let body: { success?: boolean; action?: string; hostname?: string };
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body: form,
    });
    if (!res.ok) throw new Error(`siteverify HTTP ${res.status}`);
    body = (await res.json()) as { success?: boolean; action?: string; hostname?: string };
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', stage: 'turnstile', error: err instanceof Error ? err.message : String(err) }));
    throw new HttpError('人机验证服务暂不可用，请稍后重试', 403);
  }
  const hostname = (body.hostname ?? '').toLowerCase();
  if (!body.success || body.action !== TURNSTILE_ACTION || !allowedHosts.has(hostname)) {
    throw new HttpError('人机验证未通过或令牌已过期，请刷新验证后重试', 403);
  }
  return true;
}
