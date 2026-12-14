// Connection to the integration gateway's live stream.
//
// In testing, connections closed after about 45 s, and a reconnect resumes at
// "now": anything sent while we were away is gone. At 10x speed even half a
// second is five seconds of the night. So we open the next connection BEFORE
// the old one is cut and keep both for a moment. The engine ignores the
// duplicates by message id.
import { sandboxPath, toWebSocketUrl } from './config.js';

export function connectStream({
  baseUrl, onMessage, onStatus = () => {}, WebSocketImpl = globalThis.WebSocket, log = () => {},
  rotateMs = 25000, overlapMs = 3000, silenceMs = 20000,
}) {
  const url = toWebSocketUrl(sandboxPath(baseUrl, '/v1/stream'));
  const sockets = new Set(); // live connections
  let stopped = false;
  let failures = 0;
  let pending = false;       // a new connection is on its way
  let connected = false;

  const setConnected = (v) => {
    if (v === connected) return;
    connected = v;
    onStatus({ connected: v });
    log(v ? 'stream connected' : 'stream lost, reconnecting');
  };

  const open = () => {
    if (stopped || pending) return;
    pending = true;
    const ws = new WebSocketImpl(url);
    const conn = { ws, openedAt: 0, lastMsgAt: Date.now(), dead: false };
    const lost = () => {
      if (conn.dead) return;
      conn.dead = true;
      sockets.delete(conn);
      if (!conn.openedAt) pending = false;
      if (stopped) return;
      if (![...sockets].some((c) => c.openedAt)) {
        setConnected(false);
        failures++;
        // First retry is immediate; back off only if the gateway stays down.
        setTimeout(open, failures === 1 ? 0 : Math.min(3000, 100 * 2 ** Math.min(failures, 5)));
      }
    };
    ws.onopen = () => {
      pending = false;
      failures = 0;
      conn.openedAt = Date.now();
      setConnected(true);
      // Retire the older connections once the new one has settled.
      setTimeout(() => {
        for (const c of sockets) if (c !== conn && c.openedAt && c.openedAt < conn.openedAt) close(c);
      }, overlapMs);
    };
    ws.onmessage = (ev) => {
      conn.lastMsgAt = Date.now();
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      try { onMessage(m); } catch (e) { log('handler error', e.stack || e); }
    };
    ws.onclose = lost;
    ws.onerror = lost;
    conn.lost = lost;
    sockets.add(conn);
  };

  const close = (conn) => {
    conn.dead = true;
    sockets.delete(conn);
    try { conn.ws.close(); } catch { /* already gone */ }
  };

  open();

  const timer = setInterval(() => {
    const live = [...sockets].filter((c) => c.openedAt);
    const newest = live.reduce((a, c) => (!a || c.openedAt > a.openedAt ? c : a), null);
    if (newest && Date.now() - newest.openedAt > rotateMs) open();
    // A socket that goes silent without closing is replaced too.
    for (const c of sockets) {
      if (Date.now() - c.lastMsgAt > silenceMs) {
        const lost = c.lost;
        try { c.ws.close(); } catch { /* ignore */ }
        lost();
      }
    }
  }, 500);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      for (const c of [...sockets]) close(c);
    },
  };
}
