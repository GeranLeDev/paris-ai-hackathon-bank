import { config } from './src/config.js';
import { initLog, log } from './src/log.js';
import { initStore } from './src/store.js';

initLog(`${config.dataDir}/logs`);
await initStore();
const { app } = await import('./src/app.js');
const { pruneDeadUsers } = await import('./src/store.js');
// Closed sign-up accounts are cleared shortly after start and then every three minutes.
setTimeout(() => pruneDeadUsers().catch(() => {}), 20000).unref();
setInterval(() => pruneDeadUsers().catch(() => {}), 180000).unref();
const { loadSessions, saveSessions } = await import('./src/session.js');
loadSessions();

const server = app.listen(config.port, process.env.HOST || '127.0.0.1', () => {
  log('server.listening', { port: config.port, prod: config.prod, llm: Boolean(config.llm.apiKey), model: config.llm.model, test_no_transfer: process.env.BANK_TEST_NO_TRANSFER === '1' });
  if (config.prod && process.env.BANK_TEST_NO_TRANSFER === '1') { log('server.misconfigured', { why: 'BANK_TEST_NO_TRANSFER must never be set in production' }); process.exit(1); }
});
server.requestTimeout = 70000;
server.keepAliveTimeout = 130000; // longer than the reverse proxy's idle time
server.headersTimeout = 131000;

process.on('unhandledRejection', (e) => log('server.unhandled', { err: String(e && e.message) }));
process.on('uncaughtException', (e) => log('server.uncaught', { err: String(e && e.message) }));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { saveSessions(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
