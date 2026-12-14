// Entry point: wires the live stream -> engine -> camera checks, incident sink
// and control-room screen together.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, sandboxPath } from './config.js';
import { buildZoneIndex } from './normalize.js';
import { Engine } from './engine.js';
import { CameraManager } from './camera.js';
import { Sink } from './sink.js';
import { connectStream } from './gateway.js';
import { createServer } from './server.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function loadSite(baseUrl) {
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch(sandboxPath(baseUrl, '/v1/site'), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
      const site = await r.json();
      if (Array.isArray(site.features)) return site;
    } catch (e) {
      log(`site map attempt ${i} failed: ${e.message}`);
    }
  }
  log('using the bundled copy of the site map');
  return JSON.parse(fs.readFileSync(path.join(root, 'data', 'site-fallback.json'), 'utf8'));
}

async function main() {
  const config = loadConfig();
  const zoneIndex = buildZoneIndex(await loadSite(config.sandboxUrl));
  const engine = new Engine(zoneIndex, { runTag: Date.now().toString(36).slice(-4) });
  const sink = new Sink({ url: config.sinkUrl, log });
  const camera = new CameraManager({ baseUrl: config.sandboxUrl, engine, zoneIndex, log });
  let connected = false;

  const web = createServer({
    engine, zoneIndex, port: config.port,
    getStatus: () => ({ connected, sink: sink.stats, camera: camera.status }),
  });

  engine.on('incident', (inc, info = {}) => {
    sink.submit(inc);
    web.markDirty();
    if (info.changed !== false) log(`${inc.id} ${inc.classification} ${inc.cause} ${inc.zones.join(',')} | ${inc.why}`);
  });
  engine.on('needCamera', (inc) => camera.request(inc));

  const stream = connectStream({
    baseUrl: config.sandboxUrl,
    log,
    onStatus: (s) => { connected = s.connected; web.markDirty(); },
    onMessage: (m) => { engine.ingest(m); web.markDirty(); },
  });

  log(`control-room view on port ${config.port}`);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { stream.stop(); web.close(); setTimeout(() => process.exit(0), 200); });
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
