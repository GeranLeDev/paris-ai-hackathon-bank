// Emergency switches that take effect without a redeploy. They are read from
// <data dir>/flags.json (re-read at most once per second). Missing file = everything on.
//   {"slowdown": false}       all delays and the invisible form trap are switched off.
//   {"chat_challenge": false} the chatbot no longer asks a logic question before sending.
//   {"pdf_only": true}        only PDF files are accepted as documents (no text file, no typed text).
//   {"chat_money": false}     the chatbot stops preparing transfers (balance and questions still work,
//                           the Transfer page still works). Use only if the chatbot is being abused.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { log } from './log.js';

const DEFAULTS = { chat_money: true, slowdown: true, chat_challenge: true, pdf_only: false };
let cached = { ...DEFAULTS };
let readAt = 0;
let last = '';

export function flags() {
  const now = Date.now();
  if (now - readAt < 1000) return cached;
  readAt = now;
  let next = { ...DEFAULTS };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'flags.json'), 'utf8'));
    for (const k of Object.keys(DEFAULTS)) if (typeof raw[k] === 'boolean') next[k] = raw[k];
  } catch { next = { ...DEFAULTS }; }
  const sig = JSON.stringify(next);
  if (sig !== last) { last = sig; log('flags.changed', next); }
  cached = next;
  return cached;
}
