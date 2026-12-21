/*
  Choose Joy Outreach · the Cloudflare Worker.

  Cloudflare serves every page, photo and file straight from the built site (dist/). This script runs only
  for addresses under /api/ (see "run_worker_first" in wrangler.jsonc), which today means the forms.
*/
import { handleForm, verifyTurnstile } from './form.js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/form') {
      return handleForm(request, env, {
        verifyTurnstile,
        /* Cloudflare Email Sending writes the headers, signs the message for our domain (DKIM) and delivers it. */
        sendEmail: (message) => env.SEND_EMAIL.send(message),
      });
    }
    if (pathname.startsWith('/api/')) {
      return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    return env.ASSETS.fetch(request);
  },
};
