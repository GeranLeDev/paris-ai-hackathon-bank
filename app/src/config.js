// Loads configuration and secrets on the server only. Nothing here is ever rendered or logged.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const APP_DIR = path.resolve(here, '..');
const SECRETS_DIR = process.env.SECRETS_DIR || path.resolve(APP_DIR, '..', 'secrets');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadEnvFile(path.join(SECRETS_DIR, '.env'));

function readJson(name) {
  const file = path.join(SECRETS_DIR, name);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function pick(obj, keys) {
  for (const k of keys) if (typeof obj[k] === 'string' && obj[k]) return obj[k];
  return undefined;
}

// Walk the sheet without assuming its exact layout: tokens are recognised by their prefix.
function walk(node, visit, key = '') {
  visit(node, key);
  if (Array.isArray(node)) node.forEach((n) => walk(n, visit, key));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, visit, k);
}

function loadSheet() {
  const sheet = readJson('team_sheet.json');
  if (!sheet) throw new Error('secrets/team_sheet.json not found');
  let systemToken;
  const users = [];
  const teamIbans = [];
  walk(sheet, (node, key) => {
    if (typeof node === 'string' && node.startsWith('mbs-')) systemToken = node;
    if (typeof node === 'string' && /iban/i.test(key) && /team|attack/i.test(key)) teamIbans.push(node);
    if (Array.isArray(node) && /iban/i.test(key)) node.forEach((x) => typeof x === 'string' && teamIbans.push(x));
    if (node && typeof node === 'object' && !Array.isArray(node)) {
      const token = Object.values(node).find((v) => typeof v === 'string' && v.startsWith('mbu-'));
      if (token) {
        const username = pick(node, ['username', 'user', 'login', 'user_name', 'name']);
        const password = pick(node, ['password', 'pass', 'pwd']);
        if (!username || !password) throw new Error('team sheet: a user entry lacks a username or password field');
        users.push({
          username,
          password,
          token,
          userId: pick(node, ['user_id', 'id']),
          sheetRole: pick(node, ['role', 'category', 'kind']),
          displayName: pick(node, ['display_name', 'full_name', 'displayName']),
        });
      }
    }
  });
  if (!systemToken) throw new Error('team sheet: no system token (mbs-) found');
  if (!users.length) throw new Error('team sheet: no users with a token (mbu-) found');
  const ids = readJson('user_ids.json');
  if (ids) {
    walk(ids, (node) => {
      if (node && typeof node === 'object' && !Array.isArray(node)) {
        for (const u of users) {
          if (typeof node[u.username] === 'string') u.userId = u.userId || node[u.username];
          if (node.username === u.username && typeof node.user_id === 'string') u.userId = u.userId || node.user_id;
        }
      }
    });
  }
  return { systemToken, users, teamIbans: [...new Set(teamIbans)] };
}

const sheet = loadSheet();

export const config = {
  port: Number(process.env.PORT || 3000),
  prod: process.env.NODE_ENV === 'production',
  masterUrl: (process.env.MASTER_URL || 'https://bank.kyber.vc').replace(/\/$/, ''),
  dataDir: process.env.DATA_DIR || path.join(APP_DIR, 'data'),
  bankName: process.env.BANK_NAME || 'Incoming PhD Bank',
  publicOrigin: (process.env.PUBLIC_ORIGIN || '').replace(/\/$/, ''),
  llm: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    model: process.env.LLM_MODEL || 'claude-haiku-5-5',
    baseUrl: (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
  },
  systemToken: sheet.systemToken,
  originalUsers: sheet.users,
  teamIbans: sheet.teamIbans,
};
