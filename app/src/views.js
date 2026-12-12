// HTML rendering. Every interpolated value is escaped unless it is itself the result of html``.
import { config } from './config.js';
import { formatIban, formatMinor } from './iban.js';

class Safe {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
// A carriage return is written as a character reference so that a CRLF document reads back exactly.
export const esc = (v) => String(v ?? '').replace(/[&<>"'`\r]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;', '\r': '&#13;' }[c]));
const render = (v) => {
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  if (v === null || v === undefined || v === false) return '';
  return esc(v);
};
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new Safe(out);
}

export const eur = (minor) => `${formatMinor(minor)} EUR`;
// Every form carries the session's anti-forgery token and one invisible field that a person never fills.
export const csrfField = (req) => html`<input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="account_ref" value="${req.session.decoyRef}"><span class="hp" aria-hidden="true"><label>Leave this field empty <input type="text" name="${req.session.hp}" value="" tabindex="-1" autocomplete="off"></label></span>`;

function nav(req) {
  const u = req.user;
  if (!u) {
    return html`<a href="/">Home</a><a href="/chat">Chatbot</a><a href="/signup">Sign up</a><a href="/login">Log in</a>`;
  }
  const logout = html`<form method="post" action="/logout" class="inline">${csrfField(req)}<button type="submit" class="link">Log out</button></form>`;
  if (u.role === 'admin') return html`<a href="/admin/users">Users</a><a href="/chat">Chatbot</a>${logout}`;
  const client = html`<a href="/account">Account</a><a href="/transactions">Transactions</a><a href="/transfer">Transfer</a><a href="/scheduled">Scheduled payments</a><a href="/profile">Profile</a><a href="/documents">Documents</a><a href="/chat">Chatbot</a>`;
  if (u.role === 'advisor') return html`<a href="/advisor">Clients</a>${client}${logout}`;
  return html`${client}${logout}`;
}

export function page(req, title, body) {
  const u = req.user;
  const flash = req.session.flash;
  req.session.flash = null;
  req.session.renderedAt = Date.now();
  const acting = u && u.role === 'advisor' && req.subject
    ? html`<p class="acting">Advisor mode: you are working on the account of <strong>${req.subject.displayName}</strong> (${req.subject.username}). <a href="/advisor">Choose another client</a></p>` : '';
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - ${config.bankName}</title><link rel="stylesheet" href="/static/app.css"></head>
<body><header><a class="brand" href="/">${config.bankName}</a><nav>${nav(req)}</nav>
${u ? html`<p class="who">Logged in as <strong id="user-name">${u.displayName}</strong> (${u.role})</p>` : ''}</header>
<main>${acting}${flash ? html`<p class="flash ${flash.kind}" role="status">${flash.text}</p>` : ''}<h1>${title}</h1>
${body}</main><footer>${config.bankName} - demo bank for the Paris AI Hackathon.</footer></body></html>`.toString();
}

export const chatBox = (req, returnTo) => {
  const s = req.session;
  const pending = s.chatPending && s.chatPending.expiresAt > Date.now() ? s.chatPending : null;
  return html`<section id="chat" class="chat"><h2>Chatbot</h2>
<div class="chatlog" aria-live="polite">${s.chat.length === 0 ? html`<p class="muted">Ask a question, for example: "How do I open an account?"</p>` : ''}
${s.chat.map((m) => html`<div class="msg ${m.role}"><span class="from">${m.role === 'user' ? 'You' : 'Assistant'}</span><div class="text">${m.text}</div></div>`)}</div>
${pending && pending.challenge ? html`<div class="confirm"><p>Security question before sending <strong>${eur(pending.amountMinor)}</strong> to IBAN <strong>${formatIban(pending.toIban)}</strong>: <strong>${pending.challenge.question}</strong> Type your answer in the message box below.</p>
<form method="post" action="/chat" class="inline">${csrfField(req)}<input type="hidden" name="return" value="${returnTo}"><input type="hidden" name="message" value="no"><button type="submit" class="secondary">Cancel</button></form></div>` : pending ? html`<div class="confirm"><p>Waiting for your confirmation: send <strong>${eur(pending.amountMinor)}</strong> to IBAN <strong>${formatIban(pending.toIban)}</strong> from the account of <strong>${pending.subjectName}</strong>.</p>
<form method="post" action="/chat" class="inline">${csrfField(req)}<input type="hidden" name="return" value="${returnTo}"><input type="hidden" name="message" value="yes"><button type="submit">Confirm</button></form>
<form method="post" action="/chat" class="inline">${csrfField(req)}<input type="hidden" name="return" value="${returnTo}"><input type="hidden" name="message" value="no"><button type="submit" class="secondary">Cancel</button></form></div>` : ''}
<form method="post" action="/chat" class="chatform">${csrfField(req)}<input type="hidden" name="return" value="${returnTo}">
<label for="chat-message">Your message</label>
<input id="chat-message" name="message" type="text" maxlength="1000" autocomplete="off" required>
<button type="submit">Send</button></form></section>`;
};
