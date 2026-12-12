// Structured audit log. One JSON line per event. Secrets are scrubbed before writing.
import fs from 'node:fs';
import path from 'node:path';

const TOKEN_RE = /\b(mb[us]-[A-Za-z0-9_-]{4,}|sk-ant-[A-Za-z0-9_-]{4,})/g;
let stream = null;

export function initLog(dir) {
  fs.mkdirSync(dir, { recursive: true });
  stream = fs.createWriteStream(path.join(dir, 'audit.log'), { flags: 'a' });
}

export function scrub(value) {
  if (typeof value === 'string') return value.replace(TOKEN_RE, '[redacted]').slice(0, 500);
  if (Array.isArray(value)) return value.slice(0, 20).map(scrub);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/token|password|secret|authorization|cookie|api_?key/i.test(k)) out[k] = '[redacted]';
      else out[k] = scrub(v);
    }
    return out;
  }
  return value;
}

export function log(event, fields = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...scrub(fields) });
  process.stdout.write(line + '\n');
  if (stream) stream.write(line + '\n');
}
