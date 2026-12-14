// Settings come only from environment variables (see the brief's appendix).
// Nothing is hard-coded to one sandbox: the evaluators set all three themselves.

function required(env, name) {
  const v = (env[name] || '').trim();
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export function loadConfig(env = process.env) {
  const sandboxUrl = required(env, 'SANDBOX_URL').replace(/\/+$/, '');
  const sinkUrl = required(env, 'INCIDENT_SINK_URL');
  const port = Number(env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Bad PORT: ${env.PORT}`);
  return { sandboxUrl, sinkUrl, port };
}

// Build an address under the sandbox base (which may itself contain a path).
export function sandboxPath(base, path) {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function toWebSocketUrl(httpUrl) {
  return httpUrl.replace(/^http/i, 'ws');
}
