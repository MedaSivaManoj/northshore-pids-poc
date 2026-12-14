// The incident engine. It only ever looks at message timestamps (gw_ts), never
// at the wall clock, so it behaves the same live, at 10x speed, or in a test.
import { EventEmitter } from 'node:events';
import { normalize, zoneDistance, zoneNumber } from './normalize.js';
import { decide, RULES } from './rules.js';
import { SITE_RULES, isNight } from './site-rules.js';

const S = 1000;
const GAP_MS = 20 * S;            // alarms in one zone closer than this belong together
const AGG_GAP_MS = 10 * 60 * S;   // weather alarms in protected zones are folded together this long
const GUARD_FRESH_MS = 90 * S;    // a tag reading this recent counts as "guard is there"
const WX_FRESH_MS = 3 * 60 * S;
const RESOLVE_MS = 8 * 60 * S;    // a quiet incident leaves the operator's list after this
const FAULT_CONFIRM = 2;          // consecutive bad heartbeats before we call a sensor fault
const RECHECK_OFF_ZONE_MS = 60 * S; // look again at a switched-off zone this often
const CTRL_SILENT_MS = 45 * S;    // a controller silent this long (while the stream is alive) is down

const RECENT_MS = Math.max(RULES.BURST_WINDOW_S, RULES.HARD_WINDOW_S, RULES.PAIR_WINDOW_S) * S;

const STAFF_TAG = /^(G|S)-\d+/i;

export class Engine extends EventEmitter {
  constructor(zoneIndex, { runTag = "" } = {}) {
    super();
    this.zi = zoneIndex;
    this.idPrefix = runTag ? `inc-${runTag}-` : "inc-"; // keeps ids unique across restarts
    this.now = 0;
    this.seen = new Set();
    this.seq = 0;
    this.incidents = new Map();
    this.openByZone = new Map();     // zone -> open alarm incident
    this.recent = new Map();         // zone -> [{t, level}] (for the burst windows)
    this.guards = new Map();         // tag -> {zone, t}
    this.weather = null;
    this.zoneHealth = new Map();     // zone -> {state, bad, faultIncident}
    this.ctrlSeen = new Map();       // ctrl -> last heartbeat t
    this.ctrlDown = new Map();       // ctrl -> incident
    this.contiguousSince = 0;       // start of our current unbroken run of messages
    this.stats = { messages: 0, alarms: 0, unknown: 0, duplicates: 0 };
  }

  // ---- input -------------------------------------------------------------
  ingest(envelope) {
    if (!envelope || !envelope.id) return;
    if (this.seen.has(envelope.id)) { this.stats.duplicates++; return; }
    this.seen.add(envelope.id);
    this.stats.messages++;
    let events;
    try { events = normalize(envelope, this.zi); } catch { this.stats.unknown++; return; }
    for (const e of events) {
      if (e.t > this.now) this.now = e.t;
      switch (e.kind) {
        case 'weather': this.weather = e; break;
        case 'ble': this.onBle(e); break;
        case 'heartbeat': this.onHeartbeat(e); break;
        case 'alarm': this.onAlarm(e); break;
        default: this.stats.unknown++;
      }
    }
    this.tick();
  }

  onBle(e) {
    if (!STAFF_TAG.test(e.tag) || !e.zone) return;
    this.guards.set(e.tag, { zone: e.zone, t: e.t });
  }

  onHeartbeat(e) {
    this.ctrlSeen.set(e.ctrl, e.t);
    const down = this.ctrlDown.get(e.ctrl);
    if (down) { // controller is back
      this.ctrlDown.delete(e.ctrl);
      down.summary = `${down.summary.replace(/ \(recovered.*$/, '')} (recovered ${hhmm(e.t)})`;
      down.resolved = true; down.updated = e.t;
      this.emit('incident', down);
    }
    for (const [zone, state] of Object.entries(e.states)) {
      let h = this.zoneHealth.get(zone);
      if (!h) h = { state: 'OK', bad: 0, inc: null };
      this.zoneHealth.set(zone, h);
      h.state = state;
      // Site rule: no zone should be switched off at night.
      const offAtNight = state === 'DISABLED' && isNight(e.t);
      if (state === 'FAULT' || offAtNight) {
        h.bad++;
        if (h.bad === 1) h.firstId = e.id;
        if (h.bad >= FAULT_CONFIRM && !h.inc) h.inc = this.openFault(zone, e, h.firstId, offAtNight);
        else if (h.inc && offAtNight && e.t - h.inc.lastAlarmT >= RECHECK_OFF_ZONE_MS) this.watchOffZone(h.inc, e.t);
      } else {
        if (h.inc) {
          if (h.inc.classification === 'sensor_fault') {
            h.inc.summary = `Zone ${zone} ${h.inc.off ? 'switched back on' : 'sensor fault, recovered'} ${hhmm(e.t)}`;
            h.inc.resolved = true; h.inc.updated = e.t;
            this.emit('incident', h.inc);
          }
          h.inc = null;
        }
        h.bad = 0;
      }
    }
  }

  // The incident lists the heartbeats that first showed the problem, not every one
  // after them: a zone off for hours must not re-post thousands of ids.
  openFault(zone, e, firstId, off) {
    const inc = this.newIncident({ t: e.t, kind: 'fault' });
    inc.classification = 'sensor_fault';
    inc.cause = 'unknown';
    inc.zones = [zone];
    inc.heartbeats = [...new Set([firstId, e.id])];
    inc.off = off;
    inc.why = off
      ? 'The zone is switched off at night, when nobody should be working there. Check who switched it off'
      : 'The zone stopped answering the controller. The fence is not protected here';
    inc.summary = off
      ? `Zone ${zone} switched off since ${hhmm(e.t)} (night): fence not protected`
      : `Zone ${zone} sensor not responding since ${hhmm(e.t)}`;
    this.emit('incident', inc);
    if (off) this.watchOffZone(inc, e.t); // no alarms will come from it, so look
    return inc;
  }

  watchOffZone(inc, t) {
    inc.lastAlarmT = t;
    this.emit('needCamera', inc);
  }

  onAlarm(a) {
    this.stats.alarms++;
    const list = this.recent.get(a.zone) || [];
    list.push({ t: a.t, level: a.level });
    this.recent.set(a.zone, list.filter((x) => a.t - x.t <= RECENT_MS));

    let inc = this.openByZone.get(a.zone);
    if (!inc || a.t - inc.lastAlarmT > gapFor(inc, a.level)) {
      inc = this.newIncident({ t: a.t, kind: 'alarm' });
      inc.zones = [a.zone];
      inc.alarms = [];
      this.openByZone.set(a.zone, inc);
    }
    inc.alarms.push({ id: a.id, t: a.t, level: a.level, ctrl: a.ctrl });
    inc.lastAlarmT = a.t;
    inc.updated = a.t;
    // A new alarm always brings the item back, even if it was "dealt with" or had
    // gone quiet. Otherwise it could hide behind an old item (insurer rule).
    inc.acked = false;
    inc.resolved = false;
    this.evaluate(inc);
  }

  // ---- decision ----------------------------------------------------------
  features(inc) {
    const zone = inc.zones[0];
    const info = this.zi.zones.get(zone);
    const at = inc.alarms.length ? inc.lastAlarmT : this.now;
    const inWindow = (x) => x.t <= at && at - x.t <= RULES.BURST_WINDOW_S * S;
    let win = (this.recent.get(zone) || []).filter(inWindow);
    if (!win.length) win = inc.alarms.filter(inWindow);
    const levels = win.map((x) => x.level);
    // Hard hits are counted over longer windows than the burst.
    let longer = (this.recent.get(zone) || []).filter((x) => x.t <= at);
    if (!longer.some((x) => x.t === at)) longer = inc.alarms;
    const hitsOver = (level, windowS) => longer.filter((x) => x.level >= level && x.t <= at && at - x.t <= windowS * S).length;
    const wx = this.weather && this.now - this.weather.t <= WX_FRESH_MS ? this.weather : null;
    return {
      zone,
      hasCamera: !!(info && info.camera) && !SITE_RULES.UNTRUSTED_CAMERAS.includes(info.camera),
      night: isNight(at),
      protectedZone: RULES.PROTECTED_ZONES.includes(zone),
      seaFacing: this.zi.seaZones.has(zone),
      treeLine: this.zi.treeZones.has(zone),
      n: levels.length,
      mean: levels.length ? levels.reduce((s, x) => s + x, 0) / levels.length : 0,
      max: levels.length ? Math.max(...levels) : 0,
      hardHits: hitsOver(RULES.HARD_LEVEL, RULES.HARD_WINDOW_S),
      pairHits: hitsOver(RULES.PAIR_LEVEL, RULES.PAIR_WINDOW_S),
      windy: !!wx && (wx.gust >= RULES.WIND_GUST_KMH || wx.wind >= RULES.WIND_AVG_KMH),
      rainy: !!wx && wx.rain >= RULES.RAIN_MM_H,
      guardNear: this.guardNear(zone, at),
      cam: inc.cam || { verdict: 'unknown', conf: 0 },
    };
  }

  guardNear(zone, at = this.now) {
    for (const g of this.guards.values()) {
      if (Math.abs(at - g.t) <= GUARD_FRESH_MS && zoneDistance(g.zone, zone) <= 1) return true;
    }
    return false;
  }

  evaluate(inc) {
    const f = this.features(inc);
    const v = decide(f);
    const prev = inc.classification;
    if (v.classification === 'intrusion' && prev !== 'intrusion' && inc.aggregate && this.splitBurst(inc)) return;
    // An incident only ever escalates while it is open: a late quiet reading must
    // never take an intrusion back off the operator's screen.
    if (prev && rank(v.classification) < rank(prev)) {
      inc.summary = this.summarise(inc, f);
      return this.touch(inc, false);
    }
    inc.classification = v.classification;
    inc.cause = v.cause;
    inc.why = v.why;
    inc.forced = !!v.forced; // shown only because of the insurer rule
    inc.aggregate = f.protectedZone && v.forced && v.cause !== 'unknown' ? true : inc.aggregate;
    inc.wantsCamera = v.wantsCamera;
    inc.summary = this.summarise(inc, f);
    this.touch(inc, prev !== v.classification);
  }

  // A break-in that starts inside a folded-up list of weather alarms becomes its
  // own incident, so it is not reported with a ten-minute-old opening time.
  splitBurst(old) {
    const isOld = (a) => old.lastAlarmT - a.t > (a.level >= RULES.HARD_LEVEL ? RULES.HARD_WINDOW_S : RULES.BURST_WINDOW_S) * S;
    const older = old.alarms.filter(isOld);
    if (!older.length) return false;
    const burst = old.alarms.filter((a) => !isOld(a));
    old.alarms = older;
    old.lastAlarmT = older[older.length - 1].t;
    old.updated = this.now;
    old.summary = this.summarise(old, {});
    this.touch(old, true);
    const inc = this.newIncident({ t: burst[0].t, kind: 'alarm' });
    inc.zones = [...old.zones];
    inc.alarms = burst;
    inc.lastAlarmT = burst[burst.length - 1].t;
    inc.updated = this.now;
    this.openByZone.set(inc.zones[0], inc);
    this.evaluate(inc);
    return true;
  }

  summarise(inc, f) {
    const z = inc.zones[0];
    const side = this.zi.zones.get(z)?.side?.replace(/ \(.*\)/, '') || '';
    const n = inc.alarms.length;
    const cam = inc.cam && inc.cam.verdict !== 'unknown' ? `, camera ${inc.cam.id}: ${inc.cam.verdict} ${(inc.cam.conf * 100).toFixed(0)}%` : '';
    const label = { intrusion: 'Intrusion', operator_review: 'Check', nuisance: 'Ignored', sensor_fault: 'Fault' }[inc.classification];
    return `${label} at zone ${z} (${side}): ${inc.why}${n > 1 ? `, ${n} alarms` : ''}${cam}`;
  }

  // The camera manager calls this with what the camera saw.
  applyCamera(incId, reading) {
    const inc = this.incidents.get(incId);
    if (!inc) return;
    inc.camAsked = true;
    // Never replace something the camera did see with "no reading".
    if (reading.verdict === 'unknown' && inc.cam && inc.cam.verdict !== 'unknown') return;
    // Once a person has been seen, a later empty view does not erase that: people move.
    if (inc.cam?.verdict === 'person' && reading.verdict !== 'person') return;
    inc.cam = reading;
    if (inc.kind === 'alarm') return this.evaluate(inc);
    // Someone on camera at a switched-off zone: no alarm can come, so this is it.
    const seen = (reading.verdict === 'person' || reading.verdict === 'vehicle') && reading.conf >= RULES.CAMERA_INTRUDER_CONF;
    if (inc.off && seen && !this.guardNear(inc.zones[0])) {
      inc.classification = 'intrusion';
      inc.cause = reading.verdict === 'person' ? 'person' : 'unknown';
      inc.why = `The zone is switched off and the camera sees a ${reading.verdict} there`;
      inc.summary = `Intrusion at zone ${inc.zones[0]}: ${inc.why}`;
      inc.updated = this.now;
      inc.resolved = false;
      this.touch(inc, true);
    }
  }

  // ---- bookkeeping -------------------------------------------------------
  newIncident({ t, kind }) {
    const id = `${this.idPrefix}${String(++this.seq).padStart(4, '0')}`;
    const inc = {
      id, kind, opened: t, updated: t, lastAlarmT: t,
      classification: null, cause: 'unknown', why: '', summary: '',
      zones: [], alarms: [], heartbeats: [], cam: null, resolved: false, acked: false, aggregate: false,
    };
    this.incidents.set(id, inc);
    return inc;
  }

  touch(inc, changed) {
    inc.version = (inc.version || 0) + 1;
    this.emit('incident', inc, { changed });
    if (inc.classification === 'sensor_fault' || !inc.wantsCamera) return;
    // Ask once; ask again when it turns into an intrusion and no person has been seen yet.
    const escalated = inc.classification === 'intrusion' && !inc.askedAsIntrusion && inc.cam?.verdict !== 'person';
    if (!inc.camAsked || escalated) {
      inc.camAsked = true;
      if (inc.classification === 'intrusion') inc.askedAsIntrusion = true;
      this.emit('needCamera', inc);
    }
  }

  // Time-driven housekeeping: close quiet incidents, detect a silent controller.
  tick() {
    const t = this.now;
    for (const [zone, inc] of this.openByZone) {
      if (t - inc.lastAlarmT > gapFor(inc, RULES.HARD_LEVEL)) this.openByZone.delete(zone);
    }
    for (const inc of this.incidents.values()) {
      if (!inc.resolved && inc.classification !== 'sensor_fault' && inc.classification !== 'intrusion' && t - inc.updated > RESOLVE_MS) inc.resolved = true;
    }
    // A controller that stops sending heartbeats while the rest of the stream is alive.
    // Gaps in OUR connection (reconnects, replays) must never look like a dead controller.
    if (!this.lastTick || t - this.lastTick > 20 * S) this.contiguousSince = t;
    this.lastTick = t;
    for (const [ctrl, seen] of this.ctrlSeen) {
      if (t - Math.max(seen, this.contiguousSince) > CTRL_SILENT_MS && !this.ctrlDown.has(ctrl)) {
        const zones = [...this.zi.zones.values()].filter((z) => z.controller === ctrl).map((z) => z.name);
        const inc = this.newIncident({ t: seen, kind: 'fault' });
        inc.classification = 'sensor_fault'; inc.cause = 'unknown'; inc.zones = zones;
        inc.why = `Controller ${ctrl} has stopped reporting. Its ${zones.length} zones are not protected`;
        inc.summary = `Controller ${ctrl} silent since ${hhmm(seen)}: zones ${zones[0]}-${zones[zones.length - 1]} not protected`;
        this.ctrlDown.set(ctrl, inc);
        this.emit('incident', inc);
      }
    }
  }

  // Everything the operator screen needs.
  snapshot() {
    const visible = [...this.incidents.values()]
      .filter((i) => i.classification && i.classification !== 'nuisance' && !i.resolved && !i.acked)
      .sort((a, b) => rank(b.classification) - rank(a.classification) || b.updated - a.updated);
    const counts = { intrusion: 0, operator_review: 0, nuisance: 0, sensor_fault: 0 };
    for (const i of this.incidents.values()) if (i.classification) counts[i.classification]++;
    const zones = {};
    for (const z of this.zi.zones.keys()) zones[z] = { state: 'quiet' };
    for (const [z, h] of this.zoneHealth) if (zones[z]) zones[z].state = h.state === 'FAULT' ? 'fault' : h.state === 'DISABLED' ? 'disabled' : 'quiet';
    for (const i of visible.slice().reverse()) {
      for (const z of i.zones) if (zones[z]) zones[z].state = i.classification === 'intrusion' ? 'intrusion' : i.classification === 'sensor_fault' ? 'fault' : 'review';
    }
    const guards = [...this.guards]
      .filter(([, g]) => this.now - g.t <= GUARD_FRESH_MS)
      .map(([tag, g]) => ({ tag, zone: g.zone }));
    // Insurer rule: what happened in zones 19-23 stays listed all night. It does not
    // fade after a few quiet minutes like other "check" items.
    const tankLog = [...this.incidents.values()]
      .filter((i) => i.kind === 'alarm' && i.classification !== 'nuisance' && RULES.PROTECTED_ZONES.includes(i.zones[0]))
      .sort((a, b) => b.updated - a.updated);
    return { now: this.now, counts, visible: visible.map(publicIncident), tankLog: tankLog.map(publicIncident), zones, guards, stats: this.stats };
  }
}

// How long after its last alarm an incident still takes a new one of this level.
// Hard hits are tied together over a longer gap, so a slow climber is one incident.
function gapFor(inc, level) {
  if (inc.aggregate) return AGG_GAP_MS;
  const hard = level >= RULES.HARD_LEVEL && inc.alarms.some((x) => x.level >= RULES.HARD_LEVEL);
  return hard ? RULES.HARD_WINDOW_S * S : GAP_MS;
}

const RANK = { nuisance: 0, operator_review: 1, sensor_fault: 2, intrusion: 3 };
export const rank = (c) => RANK[c] ?? -1;

function hhmm(t) {
  return new Date(t + 5.5 * 3600e3).toISOString().slice(11, 16);
}

export function publicIncident(i) {
  return {
    id: i.id, classification: i.classification, cause: i.cause, zones: i.zones, summary: i.summary, why: i.why,
    opened: i.opened, updated: i.updated, alarms: i.alarms.length, cam: i.cam, acked: i.acked, forced: !!i.forced,
  };
}
