export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<{ success: boolean; results?: T[]; meta?: Record<string, unknown> }>;
  all<T = Record<string, unknown>>(): Promise<{ success: boolean; results: T[]; meta?: Record<string, unknown> }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<Array<{ success: boolean; results?: T[] }>>;
  exec?(query: string): Promise<unknown>;
}

export interface AssetsFetcher {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props?: unknown;
}

export interface CfRequestProperties {
  country?: string;
}

export type WorkerRequest = Request & { cf?: CfRequestProperties };

export interface Env {
  DB: D1Database;
  ASSETS: AssetsFetcher;
  ADMIN_TOKEN?: string;
  /** Secret used to sign anonymous HttpOnly identity cookies and stateless challenge tokens. */
  ANON_COOKIE_SECRET?: string;
  /** Cloudflare Turnstile site key exposed via /api/config. */
  TURNSTILE_SITE_KEY?: string;
  /** Cloudflare Turnstile secret key used for server-side siteverify. */
  TURNSTILE_SECRET?: string;
  /** Comma-separated allowed Turnstile hostnames. */
  TURNSTILE_HOSTNAMES?: string;
  /** Optional comma-separated list of extra allowed CORS origins (same-origin is always allowed). */
  ALLOWED_ORIGINS?: string;
}

declare global {
  interface SubtleCrypto {
    timingSafeEqual?(a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView): boolean;
  }
}
