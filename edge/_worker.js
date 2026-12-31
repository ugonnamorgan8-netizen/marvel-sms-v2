// Cloudflare front door for Marvel SMS (https://marvel-sms.pages.dev). Cloudflare serves the app's files itself; only /api/* is passed to the main server.
// Needed because some Nigerian networks cannot connect to *.vercel.app addresses at all.
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    const headers = new Headers(req.headers);
    headers.delete('X-Edge-Key');
    headers.set('X-Edge-Ip', req.headers.get('CF-Connecting-IP') || '');
    if (env.EDGE_KEY) headers.set('X-Edge-Key', env.EDGE_KEY);
    try {
      return await fetch((env.ORIGIN || 'https://marvel-sms-pwa.vercel.app') + url.pathname + url.search, { method: req.method, headers, body: req.body, redirect: 'manual' });
    } catch {
      return Response.json({ error: 'The server did not answer. Please try again.' }, { status: 502 });
    }
  },
};
