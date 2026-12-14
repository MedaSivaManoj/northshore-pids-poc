// Scenario tests: each one is something that could happen on a night at Plant 2.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildZoneIndex } from '../src/normalize.js';
import { Engine } from '../src/engine.js';
import { summariseReadings } from '../src/camera.js';
import { toPayload } from '../src/sink.js';
import { loadSite } from '../tools/replay.js';

const zi = buildZoneIndex(loadSite());
const T0 = Date.parse('2026-12-05T01:00:00+05:30');

function world() {
  const engine = new Engine(zi);
  let n = 0;
  const send = (sec, src, msg) => engine.ingest({ id: `m-${++n}`, gw_ts: new Date(T0 + sec * 1000).toISOString(), src, msg });
  return {
    engine,
    send,
    weather: (sec, gust = 20, rain = 0, wind = 10) => send(sec, 'weather', { wind_kmh: wind, gust_kmh: gust, dir_deg: 0, rain_mm_h: rain }),
    alarmA: (sec, zone, level) => send(sec, 'pids', { ctrl: 'A', type: 'ALARM', zone, level, ts: 'ignored' }),
    alarmB: (sec, zoneId, intensity) => send(sec, 'pids', { controller: 'B', event: 'alm', zone_id: zoneId, intensity, time: 0 }),
    guard: (sec, zone) => send(sec, 'ble', { tag: 'G-01', reader: `R-${String(zone).padStart(2, '0')}`, rssi: -70 }),
    beatA: (sec, states = {}) => send(sec, 'pids', { ctrl: 'A', type: 'HEARTBEAT', zones: { 1: 'OK', 3: 'OK', ...states } }),
    beatB: (sec) => send(sec, 'pids', { controller: 'B', event: 'hb', status: { 'E-01': 'ok' } }),
    all: () => [...engine.incidents.values()],
  };
}
const burst = (w, fn, zone, levels, start = 10) => levels.forEach((l, i) => fn(start + i * 7, zone, l));

test('a burst of strong alarms is an intrusion, with every alarm id attached', () => {
  const w = world();
  w.weather(0);
  burst(w, w.alarmA, 5, [78, 84, 80, 88]);
  const [inc] = w.all();
  assert.equal(inc.classification, 'intrusion');
  assert.deepEqual(toPayload(inc).zones, ['Z05']);
  assert.equal(toPayload(inc).alarm_ids.length, 4);
});

test('an intrusion in a gale is still caught among single wind alarms', () => {
  const w = world();
  w.weather(0, 58, 0, 31);
  w.alarmA(5, 10, 62);
  w.alarmA(6, 13, 61);
  burst(w, w.alarmA, 12, [74, 86, 79]);
  const by = Object.fromEntries(w.all().map((i) => [i.zones[0], i]));
  assert.equal(by.Z10.classification, 'nuisance');
  assert.equal(by.Z10.cause, 'weather');
  assert.equal(by.Z12.classification, 'intrusion');
});

test('the east controller format (0-1 intensity, E- zone codes) is understood', () => {
  const w = world();
  w.weather(0);
  burst(w, w.alarmB, 'E-06', [0.8, 0.88, 0.76]);
  const [inc] = w.all();
  assert.equal(inc.zones[0], 'Z24');
  assert.equal(inc.classification, 'intrusion');
});

test('insurer rule: nothing in zones 19-23 is ever set aside', () => {
  const w = world();
  w.weather(0, 60, 12, 30);
  w.guard(1, 21);
  for (const [i, z] of ['E-01', 'E-02', 'E-03', 'E-04', 'E-05'].entries()) w.alarmB(5 + i, z, 0.1);
  for (const inc of w.all()) assert.notEqual(inc.classification, 'nuisance', inc.zones[0]);
  assert.equal(w.all().length, 5);
});

test('a guard walking past is recorded as patrol, not raised', () => {
  const w = world();
  w.weather(0);
  w.guard(8, 6);
  w.alarmA(10, 6, 45);
  const [inc] = w.all();
  assert.equal(inc.classification, 'nuisance');
  assert.equal(inc.cause, 'patrol');
});

test('a strong burst beside a guard is shown for checking, never silently dropped', () => {
  const w = world();
  w.weather(0);
  w.guard(8, 6);
  burst(w, w.alarmA, 6, [80, 85, 82]);
  assert.equal(w.all()[0].classification, 'operator_review');
});

test('camera confirms a person; a later quiet reading cannot undo an intrusion', () => {
  const w = world();
  w.weather(0);
  burst(w, w.alarmA, 5, [78, 84, 80]);
  const [inc] = w.all();
  w.engine.applyCamera(inc.id, { id: 'C2', verdict: 'person', conf: 0.8 });
  assert.equal(inc.cause, 'person');
  w.engine.applyCamera(inc.id, { id: 'C2', verdict: 'animal', conf: 0.7 });
  assert.equal(inc.classification, 'intrusion');
});

test('monkeys along the tree line are set aside', () => {
  const w = world();
  w.weather(0);
  w.alarmA(10, 15, 72);
  w.alarmA(45, 16, 66);
  assert.ok(w.all().every((i) => i.classification === 'nuisance' && i.cause === 'animal'));
});

test('a zone that stops responding raises a sensor fault', () => {
  const w = world();
  w.beatA(0);
  w.beatA(10, { 3: 'NO_RESP' });
  w.beatA(20, { 3: 'NO_RESP' });
  const [inc] = w.all();
  assert.equal(inc.classification, 'sensor_fault');
  assert.deepEqual(inc.zones, ['Z03']);
});

test('a silent controller is reported, but a gap in our own connection is not', () => {
  const w = world();
  for (let s = 0; s <= 30; s += 10) { w.beatA(s); w.beatB(s + 1); }
  // Our connection drops for two minutes, then both controllers are still fine.
  w.beatA(160); w.beatB(161);
  assert.equal(w.all().length, 0);
  // Now controller B really goes quiet while A keeps talking.
  for (let s = 170; s <= 260; s += 10) w.beatA(s);
  const [inc] = w.all();
  assert.equal(inc.classification, 'sensor_fault');
  assert.ok(inc.zones.includes('Z22'));
});

test('duplicate messages are ignored', () => {
  const w = world();
  const m = { id: 'm-x', gw_ts: new Date(T0).toISOString(), src: 'pids', msg: { ctrl: 'A', type: 'ALARM', zone: 5, level: 80 } };
  w.engine.ingest(m); w.engine.ingest(m);
  assert.equal(w.all()[0].alarms.length, 1);
});

test('camera readings are voted, not trusted one at a time', () => {
  const r = (label, confidence) => ({ label, confidence });
  assert.equal(summariseReadings([r('person', 0.5), r('animal', 0.7), r('animal', 0.75), r('animal', 0.7)]).verdict, 'animal');
  assert.equal(summariseReadings([r('person', 0.9)]).verdict, 'unknown');
});

test('timestamps in posted incidents are IST with offset', () => {
  const w = world();
  w.alarmA(0, 5, 20);
  assert.equal(toPayload(w.all()[0]).opened_at, '2026-12-05T01:00:00+05:30');
});

test('insurer rule: tank-farm alarms stay listed all night, even after quiet or acknowledgement', () => {
  const w = world();
  w.weather(0);
  w.alarmB(10, 'E-02', 0.2);
  w.all()[0].acked = true;
  for (let s = 20; s <= 3600; s += 10) w.beatA(s);
  const snap = w.engine.snapshot();
  assert.equal(snap.tankLog.length, 1);
  assert.deepEqual(snap.tankLog[0].zones, ['Z20']);
});

test('a new alarm brings an acknowledged item back to the screen', () => {
  const w = world();
  w.weather(0);
  w.alarmA(10, 5, 80);
  w.all()[0].acked = true;
  w.alarmA(17, 5, 84);
  assert.equal(w.engine.snapshot().visible.length, 1);
});

test('a person seen on camera is not erased by a later empty view', () => {
  const w = world();
  w.weather(0);
  burst(w, w.alarmA, 5, [78, 84, 80]);
  const [inc] = w.all();
  w.engine.applyCamera(inc.id, { id: 'C2', verdict: 'person', conf: 0.8 });
  w.engine.applyCamera(inc.id, { id: 'C2', verdict: 'none', conf: 0.05 });
  assert.equal(inc.cause, 'person');
  assert.equal(toPayload(inc).camera.label, 'person');
});

test('site rule: a person on camera where no guard is, at night, is a break-in', () => {
  const w = world();
  w.weather(0);
  w.alarmA(10, 5, 45);
  const [inc] = w.all();
  w.engine.applyCamera(inc.id, { id: 'C2', verdict: 'person', conf: 0.75 });
  assert.equal(inc.classification, 'intrusion');
  assert.equal(inc.cause, 'person');
});

test('a faint or guard-explained sighting is not called a break-in', () => {
  const w = world();
  w.weather(0);
  w.alarmA(10, 5, 45);
  w.engine.applyCamera(w.all()[0].id, { id: 'C2', verdict: 'person', conf: 0.5 });
  assert.notEqual(w.all()[0].classification, 'intrusion');
  w.guard(100, 7);
  w.alarmA(101, 7, 45);
  const inc = w.all()[1];
  w.engine.applyCamera(inc.id, { id: 'C3', verdict: 'person', conf: 0.9 });
  assert.equal(inc.classification, 'nuisance');
});

test('site rule: a zone switched off at night is raised, and a person seen there is a break-in', () => {
  const w = world();
  const asked = [];
  w.engine.on('needCamera', (i) => asked.push(i.zones[0]));
  for (let s = 0; s <= 200; s += 10) w.beatA(s, { 3: 'DISABLED' });
  const [inc] = w.all();
  assert.equal(inc.classification, 'sensor_fault');
  assert.deepEqual(inc.zones, ['Z03']);
  assert.equal(toPayload(inc).alarm_ids.length, 2);
  assert.ok(asked.length >= 3, 'the camera keeps looking while the zone is off');
  w.engine.applyCamera(inc.id, { id: 'C2', verdict: 'person', conf: 0.8 });
  assert.equal(inc.classification, 'intrusion');
});

test('camera 4 is not trusted: an empty view from it cannot colour a break-in in zones 10-13', () => {
  const w = world();
  w.weather(0);
  const asked = [];
  w.engine.on('needCamera', (i) => asked.push(i.zones[0]));
  burst(w, w.alarmA, 12, [78, 84, 80]);
  assert.equal(w.all()[0].classification, 'intrusion');
  assert.deepEqual(asked, []);
  assert.match(w.all()[0].why, /no camera here can be relied on/);
});

test('a camera answer that arrives late is still judged against the alarms that raised it', () => {
  const w = world();
  w.weather(0);
  burst(w, w.alarmA, 5, [78, 84, 80]);
  w.beatA(120);
  const [inc] = w.all();
  w.engine.applyCamera(inc.id, { id: 'C2', verdict: 'person', conf: 0.5 });
  assert.equal(inc.cause, 'person');
});

test('a slow climber (hard hits 25 s apart) is one intrusion with every alarm id', () => {
  const w = world();
  w.weather(0);
  [78, 82, 80].forEach((l, i) => w.alarmA(10 + i * 25, 5, l));
  assert.equal(w.all().length, 1);
  assert.equal(w.all()[0].classification, 'intrusion');
  assert.equal(toPayload(w.all()[0]).alarm_ids.length, 3);
});

test('two very hard hits are never set aside, even among the monkeys', () => {
  const w = world();
  w.weather(0);
  w.alarmA(10, 15, 80);
  w.alarmA(18, 15, 84);
  assert.equal(w.all().length, 1);
  assert.equal(w.all()[0].classification, 'operator_review');
});

test('weak noise mixed into a break-in does not water it down', () => {
  const w = world();
  w.weather(0);
  [[10, 80], [12, 20], [17, 78], [20, 25], [24, 82]].forEach(([s, l]) => w.alarmA(s, 15, l));
  assert.equal(w.all()[0].classification, 'intrusion');
});

test('monkeys as recorded (two pairs, 60-80) still do not make an intrusion', () => {
  const w = world();
  w.weather(0);
  [[10, 62], [17, 76], [45, 64], [52, 66]].forEach(([s, l]) => w.alarmA(s, 16, l));
  for (const inc of w.all()) assert.notEqual(inc.classification, 'intrusion');
});
