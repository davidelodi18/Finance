// Mercati · proxy dati (Cloudflare Workers, piano gratuito: 100.000 richieste/giorno)
// Inoltra solo verso le fonti dati dell'app e risponde solo alle tue pagine.
// Uso: https://<nome>.workers.dev/?url=<URL codificato>

const ALLOWED_HOSTS = [
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'feeds.finance.yahoo.com',
  'news.google.com',
  'data-api.ecb.europa.eu',
];
const ALLOWED_ORIGINS = [
  'https://davidelodi18.github.io',
  'http://localhost',
  'http://127.0.0.1',
];

function ttlFor(u) {
  if (u.hostname === 'data-api.ecb.europa.eu') return 3600;
  if (u.hostname === 'news.google.com' || u.hostname === 'feeds.finance.yahoo.com') return 300;
  if (u.pathname.includes('/search')) return 600;
  const range = u.searchParams.get('range') || '';
  if (range === '1d' || range === '5d') return 30;   // prezzi quasi in tempo reale
  return 900;                                        // storici
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const okOrigin = ALLOWED_ORIGINS.some(o => origin === o || origin.startsWith(o + ':'));
    const cors = {
      'Access-Control-Allow-Origin': okOrigin ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return new Response('Metodo non consentito', { status: 405, headers: cors });
    if (!okOrigin) return new Response('Accesso negato', { status: 403, headers: cors });

    const target = new URL(request.url).searchParams.get('url');
    if (!target) return new Response('Parametro url mancante', { status: 400, headers: cors });
    let t;
    try { t = new URL(target); } catch (e) { return new Response('URL non valido', { status: 400, headers: cors }); }
    if (t.protocol !== 'https:' || !ALLOWED_HOSTS.includes(t.hostname)) {
      return new Response('Host non consentito', { status: 403, headers: cors });
    }

    const ttl = ttlFor(t);
    const cache = caches.default;
    const key = new Request('https://cache.mercati/' + encodeURIComponent(t.toString()));
    let res = await cache.match(key);
    if (!res) {
      const up = await fetch(t.toString(), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          'Accept': 'application/json, text/xml, application/xml, text/csv, */*',
          'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8',
        },
      });
      res = new Response(up.body, { status: up.status, headers: { 'Content-Type': up.headers.get('Content-Type') || 'text/plain', 'Cache-Control': `public, max-age=${ttl}` } });
      if (up.ok) ctx.waitUntil(cache.put(key, res.clone()));
    }
    const out = new Response(res.body, res);
    Object.entries(cors).forEach(([k, v]) => out.headers.set(k, v));
    return out;
  },
};
