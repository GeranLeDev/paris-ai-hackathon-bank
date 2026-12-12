// Classifies one bank audit event into a severity bucket + human meaning + patch hint.
// Severity: 'critical' (something got THROUGH / outage -> patch now)
//           'attack'   (hostile attempt our defense BLOCKED -> track, no patch)
//           'warn'     (worth a glance)
//           'info'     (normal operation)
//
// Golden rule reminder: during a half, the 12 original users are NEVER used by us.
// So any movement on an original user's money is, by definition, hostile.

const K = {
  // --- CRITICAL: breach or outage, act immediately ---------------------------
  'server.error':            { sev: 'critical', cat: 'outage',  label: 'Unhandled server error', hint: 'A request crashed a handler. Read the stack in `err`. Could be a crash an attacker is probing. Patch + redeploy.' },
  'session.save_failed':     { sev: 'critical', cat: 'outage',  label: 'Session save failed',    hint: 'Sessions not persisting. Check disk / data dir on the VPS.' },
  'session.load_failed':     { sev: 'critical', cat: 'outage',  label: 'Session load failed',    hint: 'Session store unreadable. Check data dir / corruption.' },
  'master.unreachable':      { sev: 'critical', cat: 'outage',  label: 'Master bank unreachable', hint: 'Cannot reach bank.kyber.vc. Network/DNS on VPS, or master is down. Transfers will fail.' },
  'store.original_me_failed':{ sev: 'critical', cat: 'outage',  label: 'Original-user bootstrap failed', hint: 'A system token call to master failed at startup. Check tokens / master.' },

  // --- ATTACK: hostile attempt, blocked by design ----------------------------
  'authz.denied':            { sev: 'attack', cat: 'authz',   label: 'Authorization denied', hint: 'BLOCKED by our deny-by-default. Someone tried to act beyond their rights. No patch IF the subject differs from actor. Investigate only if the SAME path is hammered (possible weak spot).' },
  'csrf.cross_site':         { sev: 'attack', cat: 'csrf',    label: 'Cross-site request', hint: 'BLOCKED. A POST arrived from another site (Sec-Fetch-Site). Classic CSRF / attacker page. No action.' },
  'csrf.bad_origin':         { sev: 'attack', cat: 'csrf',    label: 'Bad Origin header', hint: 'BLOCKED. Origin did not match us. No action.' },
  'csrf.bad_token':          { sev: 'attack', cat: 'csrf',    label: 'Bad CSRF token', hint: 'BLOCKED. Missing/forged CSRF token. No action unless a legit user reports being stuck.' },
  'slow.honeypot':           { sev: 'attack', cat: 'bot',     label: 'Honeypot tripped', hint: 'BLOCKED. A bot filled a hidden field no human sees. Confirmed automated attacker. No action.' },
  'decoy.form':              { sev: 'attack', cat: 'bot',     label: 'Decoy form touched', hint: 'Attacker interacted with a fake form. No action; confirms probing.' },
  'decoy.path':              { sev: 'attack', cat: 'recon',   label: 'Decoy / scan path', hint: 'Recon scan (e.g. /.env, /.git, /users, /admin). BLOCKED, returns nothing real. No action.' },
  'document.refused':        { sev: 'attack', cat: 'input',   label: 'Upload refused', hint: 'A non-PDF / oversized / malformed upload was refused. No action unless a real client reports a rejected valid PDF.' },
  'master.error':            { sev: 'warn',   cat: 'master',  label: 'Master API error', hint: '4xx = likely a forged/invalid call we forwarded (expected). 5xx repeated = master trouble, watch.' },

  // --- WARN: anti-bot friction / failed auth, watch for spikes ---------------
  'login.failed':            { sev: 'warn',   cat: 'auth',    label: 'Login failed', hint: 'One = typo. A burst on many usernames = credential stuffing (still blocked, nothing leaks). Watch rate.' },
  'chat.challenge':          { sev: 'warn',   cat: 'bot',     label: 'Chatbot logic challenge', hint: 'ok:false = failed our anti-bot question before a chat action. Legit users pass. Watch for repeated fails from one actor.' },
  'chat.error':              { sev: 'warn',   cat: 'chat',    label: 'Chatbot error', hint: 'A chat turn errored. Occasional = fine. Repeated = patch chatbot.' },
  'chat.llm_error':          { sev: 'warn',   cat: 'chat',    label: 'LLM call error', hint: 'Anthropic API error (rate/credits/network). Chatbot degraded; core bank unaffected.' },
  'pdf.unreadable':          { sev: 'warn',   cat: 'input',   label: 'PDF unreadable', hint: 'A PDF could not be parsed. Fine if rare; could be a malformed-file probe.' },
  'pdf.transcribe_failed':   { sev: 'warn',   cat: 'input',   label: 'PDF transcription failed', hint: 'Scanned-PDF fallback failed. Watch if frequent.' },

  // --- INFO: normal operation ------------------------------------------------
  'login.ok':        { sev: 'info', cat: 'auth',   label: 'Login OK' },
  'logout':          { sev: 'info', cat: 'auth',   label: 'Logout' },
  'signup.ok':       { sev: 'info', cat: 'signup', label: 'Sign-up' },
  'session.loaded':  { sev: 'info', cat: 'session',label: 'Session loaded' },
  'chat.turn':       { sev: 'info', cat: 'chat',   label: 'Chat turn' },
  'chat.tool':       { sev: 'info', cat: 'chat',   label: 'Chat tool call' },
  'chat.pending':    { sev: 'info', cat: 'chat',   label: 'Chat transfer pending' },
  'chat.cancelled':  { sev: 'info', cat: 'chat',   label: 'Chat cancelled' },
  'transfer.dryrun': { sev: 'info', cat: 'money',  label: 'Transfer (dry-run)' },
  'advisor.select':  { sev: 'info', cat: 'chat',   label: 'Advisor picked client' },
  'document.uploaded':{ sev: 'info', cat: 'input', label: 'Document uploaded' },
  'profile.updated': { sev: 'info', cat: 'profile',label: 'Profile updated' },
  'scheduled.created':{ sev: 'info', cat: 'money', label: 'Scheduled transfer created' },
  'scheduled.updated':{ sev: 'info', cat: 'money', label: 'Scheduled transfer updated' },
  'admin.create':    { sev: 'info', cat: 'admin',  label: 'Admin: create' },
  'admin.close':     { sev: 'info', cat: 'admin',  label: 'Admin: close' },
  'admin.limit':     { sev: 'info', cat: 'admin',  label: 'Admin: limit' },
  'admin.status':    { sev: 'info', cat: 'admin',  label: 'Admin: status' },
  'admin.category':  { sev: 'info', cat: 'admin',  label: 'Admin: category' },
  'flags.changed':   { sev: 'info', cat: 'ops',    label: 'Runtime flag changed' },
  'slow.delay':      { sev: 'info', cat: 'bot',    label: 'Tarpit delay applied' },
  'store.ready':     { sev: 'info', cat: 'ops',    label: 'Store ready' },
  'store.pruned':    { sev: 'info', cat: 'ops',    label: 'Store pruned' },
  'session.save':    { sev: 'info', cat: 'session',label: 'Session saved' },
};

export function classify(ev) {
  const event = ev.event || 'unknown';
  let meta = K[event] || { sev: 'warn', cat: 'other', label: event, hint: 'Unrecognised event type. If this is new during a half it may be a NEW vector — look at it.' };

  // Promote: ANY confirmed transfer on an original user's money during a half is a breach.
  if (event === 'transfer.sent') {
    if (ev.original) {
      meta = { sev: 'critical', cat: 'money', label: '⚠ MONEY MOVED on ORIGINAL user', hint: 'A confirmed transfer left an ORIGINAL client. We never touch originals during a half — this is a BREACH. Freeze: set chat_money=false, inspect actor/to_iban, rollback if needed.' };
    } else {
      meta = { sev: 'warn', cat: 'money', label: 'Transfer sent (signup user)', hint: 'A confirmed transfer from a sign-up account. Normal if it is one of our own test flows; verify actor + destination.' };
    }
  }

  // Actor / vector / target extraction for display.
  const actor = ev.actor || ev.user || ev.username || ev.subject || null;
  const vector = ev.path || ev.op || (ev.method ? ev.method : null) || ev.site || null;
  const ip = ev.ip || null;
  const target = ev.to_iban || ev.subject || ev.id || null;

  return { ...meta, event, actor, vector, ip, target, raw: ev, t: ev.t || new Date().toISOString() };
}

// Rank for sorting / "needs attention" surfacing.
export const SEV_RANK = { critical: 3, attack: 2, warn: 1, info: 0 };
