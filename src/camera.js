// Camera checks. The vision system is noisy: watching monkeys it flips between
// "animal" (~0.7) and "person" (~0.45-0.5) from one reading to the next. So we
// never trust a single reading: we take several and vote.
//
// A reading only counts if it is (a) of the zone we asked for and (b) stamped
// close to the stream's current time. Anything else is treated as "no picture".
// A missing picture never lowers an alert.
import { sandboxPath } from './config.js';
import { SITE_RULES } from './site-rules.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Pure: samples [{label, confidence}] -> {verdict, conf, n}. Majority by count, mean confidence. */
export function summariseReadings(samples) {
  const usable = samples.filter((s) => s && typeof s.label === 'string');
  if (usable.length < 2) return { verdict: 'unknown', conf: 0, n: usable.length };
  const by = new Map();
  for (const s of usable) {
    const e = by.get(s.label) || { n: 0, sum: 0 };
    e.n++; e.sum += Number(s.confidence) || 0;
    by.set(s.label, e);
  }
  // Majority label wins. A tie goes to the more worrying label.
  const worry = { person: 4, vehicle: 3, animal: 2, none: 1 };
  let best = null;
  for (const [label, e] of by) {
    if (!best || e.n > best.e.n || (e.n === best.e.n && (worry[label] || 0) > (worry[best.label] || 0))) best = { label, e };
  }
  return { verdict: best.label, conf: best.e.sum / best.e.n, n: usable.length };
}

const score = (inc) => ({ intrusion: 3, operator_review: 2, sensor_fault: 1, nuisance: 0 }[inc.classification] ?? 0);

// Checks for low-priority items are dropped once the alarm is this old (stream time).
const STALE_MS = 60 * 1000;

export class CameraManager {
  constructor({
    baseUrl, engine, zoneIndex, fetchImpl = globalThis.fetch, log = () => {},
    samples = 5, intervalMs = 300, pollMs = 250, deadlineMs = 9000, freshMs = 90 * 1000,
  }) {
    Object.assign(this, { baseUrl, engine, zi: zoneIndex, fetch: fetchImpl, log, samples, intervalMs, pollMs, deadlineMs, freshMs });
    this.queues = new Map();  // camera id -> waiting jobs
    this.current = new Map(); // camera id -> job being worked on
    this.running = new Set();
    this.status = { requests: 0, seen: 0, noPicture: 0, failed: 0, lastError: null };
  }

  request(inc) {
    const zone = inc.zones[0];
    const cam = this.zi.zones.get(zone)?.camera;
    if (!cam || SITE_RULES.UNTRUSTED_CAMERAS.includes(cam)) return;
    const q = this.queues.get(cam) || [];
    this.queues.set(cam, q);
    const cur = this.current.get(cam);
    // Something more serious elsewhere: interrupt the check in progress.
    if (cur && cur.inc !== inc && cur.zone !== zone && score(inc) > score(cur.inc)) cur.abort = true;
    if (!(cur && cur.inc === inc) && !q.some((j) => j.inc === inc)) q.push({ inc, zone, cam, at: Date.now() });
    if (!this.running.has(cam)) this.drain(cam);
  }

  async drain(cam) {
    this.running.add(cam);
    try {
      const q = this.queues.get(cam);
      while (q.length) {
        // Most serious first, then the newest.
        q.sort((a, b) => score(b.inc) - score(a.inc) || b.at - a.at);
        const job = q.shift();
        if (job.inc.resolved) continue;
        if (score(job.inc) < 3 && this.engine.now - job.inc.lastAlarmT > STALE_MS) continue;
        this.current.set(cam, job);
        try {
          const reading = await this.check(cam, job.zone, job);
          if (!job.abort) {
            if (reading.verdict === 'unknown') this.status.noPicture++; else this.status.seen++;
            this.engine.applyCamera(job.inc.id, { id: cam, ...reading });
          }
        } catch (e) {
          this.status.failed++;
          this.status.lastError = String(e.message || e);
          this.log('camera check failed', cam, job.zone, this.status.lastError);
        }
        this.current.delete(cam);
      }
    } finally {
      this.running.delete(cam);
    }
  }

  async check(cam, zone, job = {}) {
    this.status.requests++;
    const url = (action) => sandboxPath(this.baseUrl, `/v1/cameras/${cam}/${action}`);
    const call = (action, init) => this.fetch(url(action), { ...init, signal: AbortSignal.timeout(4000) });
    const deadline = Date.now() + this.deadlineMs;

    let accepted = false;
    while (!accepted && !job.abort && Date.now() < deadline) {
      const r = await call('look', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ zone }) });
      if (r.status === 202) accepted = true;
      else if (r.status === 409) await sleep(this.pollMs); // still moving
      else throw new Error(`look ${cam} ${zone}: HTTP ${r.status}`);
    }

    // Poll instead of trusting eta_s: at 10x we do not know which clock it counts in.
    const got = [];
    while (accepted && !job.abort && got.length < this.samples && Date.now() < deadline) {
      const r = await call('detection');
      let usable = false;
      if (r.status === 200) {
        const d = await r.json();
        const fresh = !this.engine.now || Math.abs(Date.parse(d.ts) - this.engine.now) <= this.freshMs;
        if (d.zone === zone && fresh) { got.push({ label: d.label, confidence: d.confidence }); usable = true; }
      }
      await sleep(usable ? this.intervalMs : this.pollMs);
    }
    return summariseReadings(got);
  }
}
