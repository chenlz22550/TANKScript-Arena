import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './apps/worker/src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'tankscript-arena',
    entrypoint,
    compatibilityDate: '2026-12-20',
    compatibilityFlags: ['nodejs_compat'],
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    assets: {
      directory: './apps/web/dist',
      binding: 'ASSETS',
      htmlHandling: 'auto-trailing-slash',
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    env: {
      DB: bindings.d1({ id: 'e815763f-32ec-4edd-866c-222688ba2126' }),
      TURNSTILE_SITE_KEY: '0x4AAAAAAG5NKIEUxPNLSLW9',
      TURNSTILE_HOSTNAMES: 'tankscript-arena.dudutou.workers.dev',
    },
  },
});
