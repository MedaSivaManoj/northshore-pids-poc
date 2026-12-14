// Shows the control-room view with a recorded night, without any sandbox.
//   node tools/demo.js [start] [speed]
//   node tools/demo.js 2026-12-07T00:40:00+05:30 10     (the intruder in the gale)
// Then open http://localhost:8080 (or set PORT).
import { fileURLToPath } from 'node:url';
import { buildZoneIndex } from '../src/normalize.js';
import { Engine } from '../src/engine.js';
import { createServer } from '../src/server.js';
import { readMessages, loadSite } from './replay.js';

const start = Date.parse(process.argv[2] || '2026-12-07T00:40:00+05:30');
const speed = Number(process.argv[3] || 10);
const port = Number(process.env.PORT || 8080);

const msgs = readMessages(fileURLToPath(new URL('../test/fixtures/history.jsonl.gz', import.meta.url)));
const zoneIndex = buildZoneIndex(loadSite());
const engine = new Engine(zoneIndex);
const web = createServer({ engine, zoneIndex, port, getStatus: () => ({ connected: true }) });
engine.on('incident', () => web.markDirty());

let i = msgs.findIndex((m) => Date.parse(m.gw_ts) >= start);
if (i < 0) { console.error('nothing recorded at or after that time'); process.exit(1); }
const t0 = Date.now();
setInterval(() => {
  const until = start + (Date.now() - t0) * speed;
  while (i < msgs.length && Date.parse(msgs[i].gw_ts) <= until) { engine.ingest(msgs[i++]); web.markDirty(); }
}, 100);
console.log(`demo on http://localhost:${port} from ${new Date(start).toISOString()} at ${speed}x`);
