// A local stand-in for the sandbox, to rehearse the held-back night end to end:
// a recorded night on /v1/stream at 10x, connections cut every 45 s, cameras that
// behave as the camera document describes, and an incident sink that checks the
// format. Nothing here is used by the app itself.
//
//   node tools/fake-sandbox.js [start] [speed] [minutesOfNight]
//   then run the app with SANDBOX_URL=http://localhost:7000
//                         INCIDENT_SINK_URL=http://localhost:7000/sink/incidents
//
// The camera's "truth" (who is at the fence) is our own reading of the recorded
// nights, not anything the sandbox published.
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readMessages, loadSite } from './replay.js';
import { buildZoneIndex } from '../src/normalize.js';

const start = Date.parse(process.argv[2] || '2026-12-07T00:45:00+05:30');
const speed = Number(process.argv[3] || 10);
const minutes = Number(process.argv[4] || 15);
const port = Number(process.env.FAKE_PORT || 7000);
const zi = buildZoneIndex(loadSite());
const msgs = readMessages(fileURLToPath(new URL('../test/fixtures/history.jsonl.gz', import.meta.url)))
  .filter((m) => { const t = Date.parse(m.gw_ts); return t >= start && t < start + minutes * 60000; });

const PEOPLE = [
  { zone: 'Z12', from: '2026-12-07T00:50:00+05:30', to: '2026-12-07T00:52:30+05:30' },
  { zone: 'Z24', from: '2026-12-03T01:47:00+05:30', to: '2026-12-03T01:49:30+05:30' },
];

let t0 = null;
const now = () => (t0 === null ? start : start + (Date.now() - t0) * speed);
const sockets = new Map(); // socket -> index of next message
const incidents = new Map();
const problems = [];
const looks = [];

function frame(text) {
  const data = Buffer.from(text);
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x81, n]) : Buffer.from([0x81, 126, n >> 8, n & 255]);
  return Buffer.concat([head, data]);
}

const cameras = new Map([...zi.cameras.values()].map((c) => [c.id, { covers: c.covers, zone: c.covers[0], readyAt: 0 }]));

function detection(zone) {
  const t = now();
  if (PEOPLE.some((p) => p.zone === zone && t >= Date.parse(p.from) && t <= Date.parse(p.to))) return { label: 'person', confidence: 0.6 + Math.random() * 0.25 };
  if (zi.treeZones.has(zone)) return { label: Math.random() < 0.7 ? 'animal' : 'person', confidence: 0.45 + Math.random() * 0.1 };
  return { label: 'none', confidence: Math.random() * 0.1 };
}

const CLASSES = ['intrusion', 'operator_review', 'nuisance', 'sensor_fault'];
const CAUSES = ['person', 'animal', 'weather', 'patrol', 'tamper', 'unknown'];
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?\+05:30$/;
function check(p) {
  const bad = [];
  if (!p.incident_id) bad.push('no incident_id');
  if (!ISO.test(p.opened_at) || !ISO.test(p.updated_at)) bad.push('bad timestamp');
  if (!CLASSES.includes(p.classification)) bad.push('bad classification');
  if (!CAUSES.includes(p.cause)) bad.push('bad cause');
  if (!Array.isArray(p.zones) || !p.zones.every((z) => zi.zones.has(z))) bad.push('bad zones');
  if (!Array.isArray(p.alarm_ids)) bad.push('bad alarm_ids');
  return bad;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const cam = /^\/v1\/cameras\/(C\d)\/(look|detection)$/.exec(url.pathname);
    if (url.pathname === '/v1/site') return json(200, loadSite());
    if (cam) {
      const c = cameras.get(cam[1]);
      if (Date.now() < c.readyAt) return json(409, { error: 'BUSY' });
      if (cam[2] === 'look') {
        const { zone } = JSON.parse(body || '{}');
        if (!c.covers.includes(zone)) return json(422, { error: 'ZONE_NOT_COVERED', covers: c.covers });
        const eta = zone === c.zone ? 0.3 : 5;
        c.zone = zone;
        c.readyAt = Date.now() + (eta * 1000) / speed;
        looks.push(`${cam[1]} ${zone}`);
        return json(202, { eta_s: eta });
      }
      const view = cam[1] === 'C4' ? { label: 'none', confidence: 0.02 } : detection(c.zone); // C4 points at the sky
      return json(200, { cam: cam[1], zone: c.zone, ...view, ts: new Date(now()).toISOString() });
    }
    if (url.pathname === '/sink/incidents' && req.method === 'POST') {
      let p;
      try { p = JSON.parse(body); } catch { problems.push('not JSON'); return json(400, { error: 'bad JSON' }); }
      for (const b of check(p)) problems.push(`${p.incident_id}: ${b}`);
      const prev = incidents.get(p.incident_id);
      incidents.set(p.incident_id, { ...p, shownAt: prev?.shownAt ?? (p.classification !== 'nuisance' ? now() : null), intrusionAt: prev?.intrusionAt ?? (p.classification === 'intrusion' ? now() : null) });
      return json(200, { ok: true });
    }
    if (url.pathname === '/sink/incidents') {
      const expected = msgs.filter((m) => now() >= Date.parse(m.gw_ts) && m.src === 'pids' && (m.msg.type === 'ALARM' || m.msg.event === 'alm')).map((m) => m.id);
      const covered = new Set([...incidents.values()].flatMap((i) => i.alarm_ids));
      return json(200, { now: new Date(now()).toISOString(), alarms: expected.length, missing: expected.filter((id) => !covered.has(id)), problems, looks: looks.length, incidents: [...incidents.values()] });
    }
    json(404, { error: 'not found' });
  });
});

server.on('upgrade', (req, socket) => {
  if (!req.url.startsWith('/v1/stream')) return socket.destroy();
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  if (t0 === null) t0 = Date.now();
  // A new connection picks up at "now": what was sent while away is gone.
  let i = msgs.findIndex((m) => Date.parse(m.gw_ts) > now());
  sockets.set(socket, i < 0 ? msgs.length : i);
  const drop = () => { sockets.delete(socket); socket.destroy(); };
  const timer = setTimeout(drop, 45000);
  socket.on('data', (d) => { if ((d[0] & 0x0f) === 8) { clearTimeout(timer); drop(); } });
  socket.on('error', () => {});
  socket.on('close', () => { clearTimeout(timer); sockets.delete(socket); });
});

setInterval(() => {
  const t = now();
  for (const [s, from] of sockets) {
    let i = from;
    while (i < msgs.length && Date.parse(msgs[i].gw_ts) <= t) s.write(frame(JSON.stringify(msgs[i++])));
    sockets.set(s, i);
  }
}, 20);

server.listen(port, '0.0.0.0', () => console.log(`fake sandbox on :${port}, ${msgs.length} messages from ${new Date(start).toISOString()} at ${speed}x`));
