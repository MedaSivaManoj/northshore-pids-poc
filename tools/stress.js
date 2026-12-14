// Stress test: the history holds only two real intrusions, so plant made-up ones
// in every zone of every recorded night (quiet hours, monkey time, patrols, storm)
// and count what reaches the operator. No camera answers: alarms alone.
//   node tools/stress.js
import { buildZoneIndex } from '../src/normalize.js';
import { Engine, rank } from '../src/engine.js';
import { readMessages, loadSite } from './replay.js';

const SHAPES = {
  'fast, 5 strong alarms': { levels: [74, 86, 79, 81, 72], gapS: 8 },
  'short, 3 strong': { levels: [76, 82, 78], gapS: 8 },
  'slow, 3 strong, 25 s apart': { levels: [78, 82, 80], gapS: 25 },
  'medium, 3 alarms': { levels: [66, 72, 69], gapS: 10 },
  'careful, 4 faint': { levels: [48, 55, 50, 52], gapS: 8 },
  'only 2, very strong': { levels: [80, 84], gapS: 8 },
};
const MINUTES_AFTER_22 = [40, 72, 130, 170, 200, 230, 250, 330];

const zi = buildZoneIndex(loadSite());
const history = readMessages('test/fixtures/history.jsonl.gz').map((m) => ({ m, t: Date.parse(m.gw_ts) }));
const nights = [1, 2, 3, 4, 5, 6, 7].map((day) => Date.parse(`2026-12-0${day}T22:00:00+05:30`));

function plant(zone, start, { levels, gapS }) {
  return levels.map((level, i) => {
    const t = start + i * gapS * 1000;
    const msg = zone.controller === 'A'
      ? { ctrl: 'A', type: 'ALARM', zone: Number(zone.ref), level }
      : { controller: 'B', event: 'alm', zone_id: zone.ref, intensity: level / 100, time: t / 1000 };
    return { m: { id: `planted-${i}`, gw_ts: new Date(t).toISOString(), src: 'pids', msg }, t };
  });
}

function worstClass(messages) {
  const engine = new Engine(zi);
  for (const { m } of messages) engine.ingest(m);
  let worst = 'nuisance';
  for (const inc of engine.incidents.values()) {
    if (inc.alarms.some((a) => a.id.startsWith('planted-')) && rank(inc.classification) > rank(worst)) worst = inc.classification;
  }
  return worst;
}

console.log('planted intruder               runs  intrusion  check  set aside');
for (const [name, shape] of Object.entries(SHAPES)) {
  const n = { intrusion: 0, operator_review: 0, nuisance: 0, runs: 0 };
  for (const night of nights) {
    for (const minutes of MINUTES_AFTER_22) {
      const start = night + minutes * 60_000 + 3000;
      // Only the minutes around the planted alarms matter.
      const around = history.filter((x) => x.t > start - 600_000 && x.t < start + 180_000);
      for (const zone of zi.zones.values()) {
        n[worstClass([...around, ...plant(zone, start, shape)].sort((a, b) => a.t - b.t))]++;
        n.runs++;
      }
    }
  }
  const pct = (k) => `${Math.round((100 * n[k]) / n.runs)}%`;
  console.log(`${name.padEnd(30)} ${String(n.runs).padStart(4)}  ${pct('intrusion').padStart(9)}  ${pct('operator_review').padStart(5)}  ${String(n.nuisance).padStart(9)}`);
}
