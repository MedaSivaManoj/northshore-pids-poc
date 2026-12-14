// Sends incidents to INCIDENT_SINK_URL in the format from the brief's appendix.
// The same incident_id is POSTed again whenever an incident changes.
import { rank } from './engine.js';

export function isoIST(t) {
  return new Date(t + 5.5 * 3600e3).toISOString().replace(/\.\d{3}Z$/, '+05:30');
}

export function toPayload(inc) {
  const ids = [...inc.alarms.map((a) => a.id), ...(inc.heartbeats || [])];
  const p = {
    incident_id: inc.id,
    opened_at: isoIST(inc.opened),
    updated_at: isoIST(inc.updated),
    classification: inc.classification,
    cause: inc.cause,
    zones: inc.zones,
    alarm_ids: ids,
    summary: inc.summary,
  };
  if (inc.cam && inc.cam.verdict && inc.cam.verdict !== 'unknown' && inc.cam.id) {
    p.camera = { id: inc.cam.id, label: inc.cam.verdict, confidence: Math.round(inc.cam.conf * 100) / 100 };
  }
  return p;
}

export class Sink {
  constructor({ url, fetchImpl = globalThis.fetch, log = () => {} }) {
    Object.assign(this, { url, fetch: fetchImpl, log });
    this.pending = new Map(); // incident_id -> payload (latest wins)
    this.sentJson = new Map();
    this.busy = false;
    this.stats = { sent: 0, failed: 0, lastError: null, lastStatus: null };
  }

  submit(inc) {
    if (!inc.classification) return;
    const p = toPayload(inc);
    const json = JSON.stringify(p);
    if (this.sentJson.get(p.incident_id) === json) return;
    this.pending.set(p.incident_id, { p, json, tries: 0 });
    this.pump();
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.pending.size) {
        // Serious incidents go out first.
        const [id, job] = [...this.pending.entries()].sort((a, b) => ord(b[1].p) - ord(a[1].p))[0];
        this.pending.delete(id);
        try {
          const r = await this.fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: job.json, signal: AbortSignal.timeout(5000) });
          this.stats.lastStatus = r.status;
          if (r.ok) { this.sentJson.set(id, job.json); this.stats.sent++; }
          else if ((r.status >= 500 || r.status === 429) && job.tries < 5) this.retry(id, job);
          else { this.stats.failed++; this.stats.lastError = `HTTP ${r.status} for ${id}: ${(await r.text()).slice(0, 200)}`; this.log(this.stats.lastError); }
        } catch (e) {
          this.stats.lastError = String(e.message || e);
          if (job.tries < 5) this.retry(id, job); else this.stats.failed++;
        }
      }
    } finally {
      this.busy = false;
    }
  }

  retry(id, job) {
    job.tries++;
    setTimeout(() => {
      if (!this.pending.has(id)) { this.pending.set(id, job); this.pump(); } // a newer version replaces the retry
    }, Math.min(5000, 300 * 2 ** job.tries));
  }
}

const ord = (p) => rank(p.classification);
