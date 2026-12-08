// Serveur local (sans wrangler) : sert public/ et fait tourner le worker dans Node, avec un faux KV en mémoire.
// Usage : node dev.mjs [port]   (8788 par défaut). GET /api/dev-cron exécute un passage de la tâche planifiée (cycle de nuit, puis suivi du soir).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import worker, { passage } from './src/worker.js';

const kv = new Map();
const env = {
  CACHE: {
    async get(k, type) { const v = kv.get(k)?.value ?? null; return v && type === 'json' ? JSON.parse(v) : v; },
    async getWithMetadata(k, type) { const e = kv.get(k); return { value: e ? (type === 'json' ? JSON.parse(e.value) : e.value) : null, metadata: e?.metadata ?? null }; },
    async put(k, value, o) { kv.set(k, { value, metadata: o?.metadata ?? null }); },
    async delete(k) { kv.delete(k); },
  },
  ASSETS: { fetch: async (r) => new Response(await readFile(join('public', new URL(r.url).pathname))) },
};
// Secrets locaux (comme wrangler) : fichier .dev.vars, lignes NOM=valeur (ADMIN_MDP : mot de passe de la page /admin)
try { for (const l of readFileSync('.dev.vars', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*(\w+)\s*=\s*"?(.*?)"?\s*$/); if (m) env[m[1]] = m[2]; } } catch {}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const port = +process.argv[2] || 8788;

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/') || url.pathname === '/manifest.webmanifest') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const r = url.pathname === '/api/dev-cron' ? Response.json(await passage(env)) : await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body }), env, { waitUntil() {} });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    return res.end(await r.text());
  }
  // Comme Cloudflare : /admin sert admin.html
  const file = normalize(url.pathname === '/' ? '/index.html' : extname(url.pathname) ? url.pathname : url.pathname + '.html');
  try {
    const data = await readFile(join('public', file));
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('404'); }
}).listen(port, () => console.log('http://localhost:' + port));
