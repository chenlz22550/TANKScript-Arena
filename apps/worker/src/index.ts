import { createWorkerApp } from './app';
import type { Env, ExecutionContext } from './env.d.ts';

const app = createWorkerApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return app.fetch(request, env, ctx as Parameters<typeof app.fetch>[2]);
    }
    return env.ASSETS.fetch(request);
  },
};
