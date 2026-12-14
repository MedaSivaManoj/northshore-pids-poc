// Turns the gateway's envelopes into one clean internal shape.
//
// Things the documents do not tell you (found by reading the recorded nights):
//  * Controller A (PZ-400, documented) sends {ctrl,type:"ALARM",zone:12,level:0-100,ts}.
//  * Controller B (east side, undocumented) sends {controller,event:"alm",zone_id:"E-03",
//    intensity:0-1,time:<epoch seconds>} and its heartbeat uses lower-case "ok".
//  * Controller A's own clock runs about 190 s slow. Every time we use is the
//    gateway's gw_ts, never the device clock, so the skew cannot hurt us.

const pad = (n) => String(n).padStart(2, '0');
export const zoneName = (n) => `Z${pad(n)}`;
export const zoneNumber = (z) => Number(z.slice(1));

// Cyclic distance between two zone names (the fence is a closed loop).
export function zoneDistance(a, b) {
  const d = Math.abs(zoneNumber(a) - zoneNumber(b));
  return Math.min(d, 32 - d);
}

/**
 * Index of the site map: which zones exist, which side, which camera, which
 * controller reference ("12" or "E-03") maps to which zone.
 */
export function buildZoneIndex(site) {
  const zones = new Map();
  const refs = new Map();
  const cameras = new Map();
  const features = { gates: [], buildings: [], coast: null, treeLine: null, cameras: [] };
  for (const f of site.features) {
    const p = f.properties || {};
    if (p.kind === 'fence_zone') {
      zones.set(p.zone, {
        name: p.zone,
        side: p.side,
        controller: p.controller,
        ref: String(p.controller_ref),
        camera: p.camera || null,
        coords: f.geometry.coordinates,
      });
      refs.set(String(p.controller_ref).toUpperCase(), p.zone);
    } else if (p.kind === 'camera') {
      cameras.set(p.id, { id: p.id, covers: p.covers, at: f.geometry.coordinates });
      features.cameras.push({ id: p.id, covers: p.covers, at: f.geometry.coordinates });
    } else if (p.kind === 'gate') features.gates.push({ name: p.name, at: f.geometry.coordinates });
    else if (p.kind === 'building') features.buildings.push({ name: p.name, ring: f.geometry.coordinates[0] });
    else if (p.kind === 'coastline') features.coast = f.geometry.coordinates;
    else if (p.kind === 'tree_line') features.treeLine = f.geometry.coordinates[0];
  }
  // Zones that run along the tree line (monkey country): measured from the map
  // rather than hard-coded, so a different site file would still work.
  const treeZones = new Set();
  if (features.treeLine) {
    const xs = features.treeLine.map((c) => c[0]);
    const ys = features.treeLine.map((c) => c[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const margin = 0.0004; // about 40 m
    for (const z of zones.values()) {
      const [a, b] = z.coords;
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      if (mx >= minX - margin && mx <= maxX + margin && my >= minY - margin && my <= maxY + margin) treeZones.add(z.name);
    }
  }
  const seaZones = new Set([...zones.values()].filter((z) => /sea|north/i.test(z.side)).map((z) => z.name));
  return { zones, refs, cameras, features, treeZones, seaZones };
}

function resolveZone(zi, raw) {
  if (raw == null) return null;
  const s = String(raw).trim().toUpperCase();
  if (zi.refs.has(s)) return zi.refs.get(s);
  const m = /^Z?(\d{1,2})$/.exec(s);
  if (m) {
    const z = zoneName(Number(m[1]));
    if (zi.zones.has(z)) return z;
  }
  return null;
}

function toLevel(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  // Controller A reports 0-100, controller B 0-1.
  return n <= 1 ? Math.round(n * 100) : Math.round(n);
}

function zoneState(raw) {
  const s = String(raw).trim().toUpperCase();
  if (s === 'OK') return 'OK';
  if (s === 'DISABLED') return 'DISABLED';
  return 'FAULT'; // NO_RESP and anything we have never seen before
}

/**
 * @returns {Array<object>} zero or more normalised events
 *   {kind:'alarm', id, t, zone, level, ctrl}
 *   {kind:'heartbeat', id, t, ctrl, states:{Z01:'OK',..}}
 *   {kind:'weather', id, t, wind, gust, dir, rain}
 *   {kind:'ble', id, t, tag, reader, zone, rssi}
 *   {kind:'unknown', id, t, src}
 */
export function normalize(env, zi) {
  const t = Date.parse(env.gw_ts);
  const id = env.id;
  const m = env.msg || {};
  if (!Number.isFinite(t)) return [];

  if (env.src === 'weather') {
    return [{ kind: 'weather', id, t, wind: +m.wind_kmh || 0, gust: +m.gust_kmh || 0, dir: +m.dir_deg || 0, rain: +m.rain_mm_h || 0 }];
  }

  if (env.src === 'ble') {
    const rn = /(\d+)/.exec(String(m.reader || ''));
    const zone = rn ? resolveZone(zi, rn[1]) : null;
    return [{ kind: 'ble', id, t, tag: String(m.tag), reader: m.reader, zone, rssi: m.rssi }];
  }

  if (env.src === 'pids') {
    const ctrl = String(m.ctrl ?? m.controller ?? '?').toUpperCase();
    const kind = String(m.type ?? m.event ?? '').toLowerCase();
    if (kind === 'alarm' || kind === 'alm') {
      const zone = resolveZone(zi, m.zone ?? m.zone_id);
      const level = toLevel(m.level ?? m.intensity);
      if (!zone) return [{ kind: 'unknown', id, t, src: 'pids', why: 'alarm for a zone we cannot place' }];
      return [{ kind: 'alarm', id, t, zone, level: level ?? 50, ctrl }];
    }
    if (kind === 'heartbeat' || kind === 'hb') {
      const raw = m.zones ?? m.status ?? {};
      const states = {};
      for (const [ref, st] of Object.entries(raw)) {
        const z = resolveZone(zi, ref);
        if (z) states[z] = zoneState(st);
      }
      return [{ kind: 'heartbeat', id, t, ctrl, states }];
    }
  }
  return [{ kind: 'unknown', id, t, src: env.src }];
}
