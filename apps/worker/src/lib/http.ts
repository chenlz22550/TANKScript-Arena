import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { utf8ByteLength } from '@tankscript/shared';
import type { Env, ExecutionContext } from '../env.d.ts';
import type { AdminRateLimitConfig } from './auth';

export interface WorkerAppOptions {
  now?: () => number;
  challengeTokenTtlMs?: number;
  adminRateLimitMax?: number;
  adminRateLimitWindowMs?: number;
  analyticsPruneSampleRate?: number;
}

export interface WorkerAppRuntime {
  now: () => number;
  challengeTokenTtlMs: number;
  adminRateLimit: AdminRateLimitConfig;
  analyticsPruneSampleRate?: number;
}

export const MAX_JSON_BYTES = 256 * 1024;

export const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
};

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: ContentfulStatusCode = 400,
    readonly extraHeaders?: Record<string, string>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface WorkerHonoEnv {
  Bindings: Env;
}

export const NOOP_EXECUTION_CONTEXT: ExecutionContext = {
  waitUntil() {
    // No-op fallback when invoked outside Cloudflare runtime (e.g. direct app.fetch tests).
  },
  passThroughOnException() {
    // No-op fallback.
  },
};

export function getExecutionContext(c: Context<WorkerHonoEnv>): ExecutionContext {
  try {
    return c.executionCtx as unknown as ExecutionContext;
  } catch {
    return NOOP_EXECUTION_CONTEXT;
  }
}

export function parseAllowedOrigins(env: Env): Set<string> {
  const raw = (env.ALLOWED_ORIGINS ?? '').trim();
  const out = new Set<string>();
  if (!raw) return out;
  for (const item of raw.split(',')) {
    const trimmed = item.trim();
    if (trimmed) out.add(trimmed);
  }
  return out;
}

export function isOriginAllowed(origin: string | null, requestUrl: URL, env: Env): boolean {
  if (!origin) return true;
  if (origin === requestUrl.origin) return true;
  return parseAllowedOrigins(env).has(origin);
}

export function corsHeadersFor(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  const requestUrl = new URL(request.url);
  if (!isOriginAllowed(origin, requestUrl, env)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, x-admin-token, x-requested-with',
    vary: 'Origin',
  };
}

export function applySecurityAndCorsHeaders(headers: Headers, request: Request, env: Env): void {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    headers.set(k, v);
  }
  for (const [k, v] of Object.entries(corsHeadersFor(request, env))) {
    headers.set(k, v);
  }
}

export function jsonResponse(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...corsHeadersFor(request, env),
      ...(extraHeaders ?? {}),
    },
  });
}

export function parseCookies(raw: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!raw) return map;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map.set(key, val);
  }
  return map;
}

export function isSecureRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (url.protocol === 'https:') return true;
  return request.headers.get('x-forwarded-proto')?.toLowerCase() === 'https';
}

export async function readBoundedJson<T>(request: Request): Promise<T> {
  const lenHeader = request.headers.get('content-length');
  if (lenHeader && Number(lenHeader) > MAX_JSON_BYTES) {
    throw new HttpError('Request payload exceeds 256KB limit', 413);
  }
  const text = await request.text();
  if (utf8ByteLength(text) > MAX_JSON_BYTES) {
    throw new HttpError('Request payload exceeds 256KB limit', 413);
  }
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError('Invalid JSON body', 400);
  }
}
