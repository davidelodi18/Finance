// Mercati · proxy dati (Cloudflare Workers, piano gratuito: 100.000 richieste/giorno)
// Inoltra solo verso le fonti dati dell'app e risponde solo alle tue pagine.
// Uso: https://<nome>.workers.dev/?url=<URL codificato>
// Per i bilanci Yahoo (fundamentals) gestisce da solo l'autenticazione (cookie + "crumb").

const ALLOWED_HOSTS = [
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'feeds.finance.yahoo.com',
  'news.google.com',
  'www.bing.com',
  'data-api.ecb.europa.eu',
  'www.sec.gov',
  'data.sec.gov',
];
const ALLOWED_ORIGINS = [
  'https://davidelodi18.github.io',
  'http://localhost',
  'http://127.0.0.1',
];
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
// la SEC chiede un User-Agent che identifichi chi fa la richiesta
const SEC_UA = 'Mercati personal app (github.com/davidelodi18) mercati@users.noreply.github.com';

function ttlFor(u) {
  if (u.hostname === 'data-api.ecb.europa.eu') return 3600;
  if (u.hostname.endsWith('sec.gov')) return 6 * 3600;
  if (u.pathname.includes('fundamentals-timeseries') || u.pathname.includes('quoteSummary')) return 6 * 3600;
  if (u.hostname === 'news.google.com' || u.hostname === 'feeds.finance.yahoo.com' || u.hostname === 'www.bing.com') return 300;
  if (u.pathname.includes('/search')) return 600;
  const range = u.searchParams.get('range') || '';
  if (range === '1d' || range === '5d') return 30;   // prezzi quasi in tempo reale
  return 900;                                        // storici
}

/* ---- autenticazione Yahoo (cookie + crumb), tenuta in memoria per un'ora ---- */
let YAUTH = null;
async function yahooAuth(force) {
  if (YAUTH && !force && Date.now() - YAUTH.t < 3600e3) return YAUTH;
  const r1 = await fetch('https://fc.yahoo.com/', { headers: { 'User-Agent': UA }, redirect: 'manual' });
  const raw = r1.headers.getSetCookie ? r1.headers.getSetCookie() : [r1.headers.get('set-cookie') || ''];
  const cookie = raw.map(c => c.split(';')[0].trim()).filter(Boolean).join('; ');
  const r2 = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: cookie } });
  const crumb = (await r2.text()).trim();
  if (!crumb || crumb.length > 40 || crumb.includes('<') || crumb.includes('{')) throw new Error('crumb Yahoo non ottenuto');
  YAUTH = { cookie, crumb, t: Date.now() };
  return YAUTH;
}
const needsAuth = u => u.hostname.endsWith('finance.yahoo.com') && (u.pathname.includes('fundamentals-timeseries') || u.pathname.includes('quoteSummary') || u.pathname.includes('/v7/finance/quote'));

async function upstream(t) {
  if (t.hostname.endsWith('sec.gov')) {
    return fetch(t.toString(), { headers: { 'User-Agent': SEC_UA, 'Accept': 'application/json', 'Accept-Encoding': 'gzip, deflate' } });
  }
  const headers = { 'User-Agent': UA, 'Accept': 'application/json, text/xml, application/xml, text/csv, */*', 'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8' };
  if (!needsAuth(t)) return fetch(t.toString(), { headers });
  for (let attempt = 0; attempt < 2; attempt++) {
    const a = await yahooAuth(attempt > 0);
    const u = new URL(t.toString()); u.searchParams.set('crumb', a.crumb);
    const r = await fetch(u.toString(), { headers: { ...headers, Cookie: a.cookie } });
    if (r.status !== 401 && r.status !== 403) return r;
  }
  return fetch(t.toString(), { headers });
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
      let up;
      try { up = await upstream(t); } catch (e) { return new Response('Errore fonte: ' + e.message, { status: 502, headers: cors }); }
      res = new Response(up.body, { status: up.status, headers: { 'Content-Type': up.headers.get('Content-Type') || 'text/plain', 'Cache-Control': `public, max-age=${ttl}` } });
      if (up.ok) ctx.waitUntil(cache.put(key, res.clone()));
    }
    const out = new Response(res.body, res);
    Object.entries(cors).forEach(([k, v]) => out.headers.set(k, v));
    return out;
  },
};
