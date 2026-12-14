// The control-room web server. Plain Node: no packages, nothing loaded from the
// internet, because the site network is isolated.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_RULES } from './site-rules.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createServer({ engine, zoneIndex, getStatus, port }) {
  const clients = new Set();
  let dirty = true;

  const state = () => ({ ...engine.snapshot(), status: getStatus() });
  const site = () => ({
    zones: [...zoneIndex.zones.values()],
    cameras: zoneIndex.features.cameras.map((c) => ({ ...c, untrusted: SITE_RULES.UNTRUSTED_CAMERAS.includes(c.id) })),
    gates: zoneIndex.features.gates,
    buildings: zoneIndex.features.buildings,
    coast: zoneIndex.features.coast,
    treeLine: zoneIndex.features.treeLine,
  });
  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { return json(res, 400, { error: 'bad request' }); }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return fs.createReadStream(path.join(publicDir, 'index.html')).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/api/site') return json(res, 200, site());
    if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, state());
    if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true, ...getStatus() });
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(state())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const ack = /^\/api\/ack\/([\w-]+)$/.exec(url.pathname);
    if (req.method === 'POST' && ack) {
      const inc = engine.incidents.get(ack[1]);
      if (!inc) return json(res, 404, { error: 'unknown incident' });
      inc.acked = true;
      dirty = true;
      return json(res, 200, { ok: true });
    }
    json(res, 404, { error: 'not found' });
  });

  const timer = setInterval(() => {
    if (!clients.size) return;
    const data = `data: ${JSON.stringify(state())}\n\n`;
    if (dirty) for (const c of clients) c.write(data);
    else for (const c of clients) c.write(': ping\n\n');
    dirty = false;
  }, 500);
  // Refresh the clock on screen even when nothing changed.
  const clock = setInterval(() => { dirty = true; }, 2000);

  server.listen(port, '0.0.0.0');
  return {
    server,
    markDirty: () => { dirty = true; },
    close: () => { clearInterval(timer); clearInterval(clock); for (const c of clients) c.end(); server.close(); },
  };
}
