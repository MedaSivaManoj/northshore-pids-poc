// Offline replay: feeds recorded nights through the engine and scores the result.
//   node tools/replay.js <file.jsonl|file.jsonl.gz|directory> [--verbose]
// No network, no camera: this measures what the alarm patterns alone achieve.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildZoneIndex } from '../src/normalize.js';
import { Engine } from '../src/engine.js';
import { RULES } from '../src/rules.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function readMessages(target) {
  const files = fs.statSync(target).isDirectory()
    ? fs.readdirSync(target).filter((f) => /\.jsonl(\.gz)?$/.test(f)).map((f) => path.join(target, f))
    : [target];
  const out = [];
  for (const f of files) {
    let buf = fs.readFileSync(f);
    if (f.endsWith('.gz')) buf = zlib.gunzipSync(buf);
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* partial line */ }
    }
  }
  out.sort((a, b) => Date.parse(a.gw_ts) - Date.parse(b.gw_ts) || a.id.localeCompare(b.id));
  return out;
}

export function loadSite() {
  return JSON.parse(fs.readFileSync(path.join(here, '..', 'data', 'site-fallback.json'), 'utf8'));
}

export function runReplay(messages, { onIncident } = {}) {
  const zi = buildZoneIndex(loadSite());
  const engine = new Engine(zi);
  const firstSeen = new Map(); // incident -> {t, cls} at the moment it first reached the operator
  const alarmTime = new Map();
  engine.on('incident', (inc) => {
    if (onIncident) onIncident(inc);
    if (inc.classification && inc.classification !== 'nuisance' && !firstSeen.has(inc.id)) firstSeen.set(inc.id, { t: engine.now, cls: inc.classification });
  });
  for (const m of messages) {
    engine.ingest(m);
    if (m.src === 'pids') alarmTime.set(m.id, Date.parse(m.gw_ts));
  }
  return { engine, firstSeen, alarmTime };
}

const fmt = (t) => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');

export function score(res, messages) {
  const { engine, firstSeen } = res;
  const incs = [...engine.incidents.values()];
  const byAlarm = new Map();
  for (const i of incs) for (const a of i.alarms) byAlarm.set(a.id, i);

  const total = [...byAlarm.keys()].length;
  const tally = { intrusion: 0, operator_review: 0, nuisance: 0, sensor_fault: 0 };
  for (const [, i] of byAlarm) tally[i.classification]++;

  // Alarms in the insurer-protected stretch must never be nuisance.
  const protectedBad = incs.filter((i) => i.zones.some((z) => RULES.PROTECTED_ZONES.includes(z)) && i.classification === 'nuisance' && i.alarms.length);

  return { incs, total, tally, protectedBad, firstSeen };
}

// ---- command line ---------------------------------------------------------
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const target = process.argv[2];
  if (!target) { console.error('usage: node tools/replay.js <dir|file> [--verbose]'); process.exit(2); }
  const verbose = process.argv.includes('--verbose');
  const msgs = readMessages(target);
  const res = runReplay(msgs);
  const s = score(res, msgs);
  console.log(`messages ${msgs.length}  alarms ${s.total}  incidents ${s.incs.length}`);
  console.log('alarms by final class:', s.tally);
  const shown = s.incs.filter((i) => i.classification && i.classification !== 'nuisance');
  console.log(`operator-visible incidents: ${shown.length}`);
  for (const i of shown) {
    if (!verbose && i.classification === 'operator_review') continue;
    const fs_ = s.firstSeen.get(i.id);
    console.log(`  ${i.id} ${fmt(i.opened)} ${i.classification.padEnd(15)} ${i.cause.padEnd(8)} ${i.zones.join(',')} alarms=${i.alarms.length} first-shown +${fs_ ? Math.round((fs_.t - i.opened) / 1000) : '?'}s  ${i.why}`);
  }
  console.log('protected-zone alarms wrongly set aside:', s.protectedBad.length);
}
