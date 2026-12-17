import express from 'express';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi } from './api.mjs';
import { createStore } from './store.mjs';
import { createGmail } from './gmail.mjs';
import { suggestEmail } from './assist.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicPath = join(root, 'public');
const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'];
const intakeAssets = new Set(['/base.css', '/capture.css', '/capture.js', '/assets/mark.svg']);
const csp = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
  "img-src 'self' data:", "connect-src 'self'", "form-action 'self'", "base-uri 'none'",
  "object-src 'none'", "frame-ancestors 'none'",
].join('; ');

class ConfigError extends Error {}

function portNumber(value, name) {
  if (!/^[1-9]\d{0,4}$/u.test(String(value)) || Number(value) > 65535) {
    throw new ConfigError(name + ' must be 1–65535.');
  }
  return Number(value);
}

function cleanIntakeOrigin(value, port) {
  const hint = 'FIELDWORK_INTAKE_ORIGIN must be an HTTPS origin without a path, credentials or parameters. For local testing, use http://127.0.0.1:<intake-port>.';
  let url;
  try { url = new URL(value); } catch { throw new ConfigError(hint); }
  if (![url.origin, url.origin + '/'].includes(value) || url.username || url.password) {
    throw new ConfigError(hint);
  }
  if (loopback.includes(url.hostname)) {
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
        || (port && Number(url.port || 80) !== port)) throw new ConfigError(hint);
  } else if (url.protocol !== 'https:') throw new ConfigError(hint);
  return url.origin;
}

// Keep authorization a property of the socket, never the claimed hostname,
// proxy headers, cookies, or a request path dispatcher on a shared listener.
function allowedRequest(req, mode, intakeOrigin) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return false;
  const host = req.get('host')?.toLowerCase();
  if (!host || req.headersDistinct.host?.length !== 1) return false;
  if (mode === 'intake') return host === new URL(intakeOrigin).host;
  if (mode === 'preview' && host === '127.0.0.1:4173') return true;
  if (mode === 'local' && Object.keys(req.headers).some(name =>
    name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-'))) return false;
  const port = req.socket.localPort;
  return ['localhost', '127.0.0.1', '[::1]'].some(name =>
    host === (port === 80 ? name : name + ':' + port));
}

// Check the untouched origin-form target before Express routes, URL decoding or
// static file lookup. Unknown methods/encodings never reach workspace handlers.
function publicRoute(req) {
  const path = req.url.split('?', 1)[0];
  if (req.method === 'POST') return /^\/api\/public\/forms\/[a-z0-9-]{3,64}\/leads$/u.test(path);
  if (!['GET', 'HEAD'].includes(req.method)) return false;
  return intakeAssets.has(path) || /^\/(?:f|api\/public\/forms)\/[a-z0-9-]{3,64}$/u.test(path);
}

export function createApp({ store, mode = 'local', intakeOrigin: origin = null, liveDailyLimit, gmail, researchOptions } = {}) {
  if (!store) throw new ConfigError('A Fieldwork store is required.');
  if (!['local', 'intake', 'preview'].includes(mode)) throw new ConfigError('Unknown listener mode.');
  const intake = mode === 'intake';
  const intakeOrigin = mode !== 'preview' && origin ? cleanIntakeOrigin(origin) : null;
  if (intake && !intakeOrigin) throw new ConfigError('Intake requires FIELDWORK_INTAKE_ORIGIN.');
  const secure = intake && intakeOrigin.startsWith('https://');
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', false);
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (!allowedRequest(req, mode, intakeOrigin)) {
      res.set('Cache-Control', 'no-store');
      return res.status(403).json({ error: 'Open Fieldwork at its configured address.', code: 'HOST' });
    }
    if (intake) {
      if (!publicRoute(req)) return res.status(404).type('text').send('This page isn’t available.');
      delete req.headers.cookie;
      delete req.headers.authorization;
    }
    const sensitivePage = /^\/(?:app(?:\.html)?|capture\.html|f)(?:\/|$)/u.test(req.path);
    if (sensitivePage) res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' });
    next();
  });
  app.use('/api', createApi({
    store, mode, intakeOrigin, publicOrigin: intake ? intakeOrigin : undefined,
    secureCookies: secure, liveDailyLimit: mode === 'local' ? liveDailyLimit : 0,
    gmail: mode === 'local' ? gmail : undefined,
    researchOptions: mode === 'local' ? researchOptions : undefined,
  }));
  function shell(res, filename, next) {
    res.sendFile(join(publicPath, filename), { cacheControl: false, lastModified: false }, (error) => { if (error) next(error); });
  }
  app.get('/f/:slug', (_req, res, next) => shell(res, 'capture.html', next));
  if (intake) {
    for (const asset of intakeAssets) {
      app.get(asset, (_req, res, next) => shell(res, asset.slice(1), next));
    }
  } else {
    app.get('/app', (_req, res, next) => shell(res, 'app.html', next));
    app.get('/', (_req, res, next) => shell(res, 'index.html', next));
    app.use(express.static(publicPath, { dotfiles: 'ignore', index: false, redirect: false, maxAge: 0 }));
  }
  app.use((_req, res) => res.status(404).type('text').send('This page isn’t available.'));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) { res.destroy(); return; }
    if (error?.status === 404) { res.status(404).type('text').send('This page isn’t available.'); return; }
    res.status(500).type('text').send('Fieldwork couldn’t finish the request.');
  });
  return app;
}

async function listen(app, host, port, field) {
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000, maxHeaderSize: 8_192 }, app);
  return new Promise((done, reject) => {
    const fail = error => reject(new ConfigError(error.code === 'EADDRINUSE'
      ? 'Fieldwork couldn’t start because that port is in use. Set a different ' + field + '.'
      : 'Fieldwork couldn’t start its listener. Check ' + field + ' and local network permissions.'));
    server.once('error', fail);
    server.listen(port, host, () => {
      server.off('error', fail);
      done(server);
    });
  });
}

function stop(server) {
  return new Promise(resolveStop => server.close(resolveStop));
}

export async function start({ env = process.env, previewBridge = false } = {}) {
  if (env.PUBLIC_ORIGIN || env.FIELDWORK_MODE) {
    throw new ConfigError('Remove PUBLIC_ORIGIN and FIELDWORK_MODE. Never proxy the owner workspace. For public forms, configure FIELDWORK_INTAKE_PORT and FIELDWORK_INTAKE_ORIGIN.');
  }
  const requestedHost = env.HOST || '127.0.0.1';
  if (!loopback.includes(requestedHost)) throw new ConfigError('HOST must be 127.0.0.1, localhost or ::1. Never expose the owner workspace.');
  // Never rely on DNS or host-file overrides for the private listener.
  const host = requestedHost.includes(':') ? '::1' : '127.0.0.1';
  const port = portNumber(env.PORT || '4173', 'PORT');
  const hasIntake = Boolean(env.FIELDWORK_INTAKE_PORT || env.FIELDWORK_INTAKE_ORIGIN);
  if (hasIntake && (previewBridge || !env.FIELDWORK_INTAKE_PORT || !env.FIELDWORK_INTAKE_ORIGIN)) {
    throw new ConfigError('Set both FIELDWORK_INTAKE_PORT and FIELDWORK_INTAKE_ORIGIN, only outside preview mode.');
  }
  const intakePort = hasIntake ? portNumber(env.FIELDWORK_INTAKE_PORT, 'FIELDWORK_INTAKE_PORT') : null;
  if (intakePort === port) throw new ConfigError('Choose a FIELDWORK_INTAKE_PORT different from the private PORT.');
  const intakeOrigin = hasIntake ? cleanIntakeOrigin(env.FIELDWORK_INTAKE_ORIGIN, intakePort) : null;
  const liveDailyLimit = Number(env.FIELDWORK_SEARCH_DAILY_LIMIT ?? '20');
  if (!Number.isInteger(liveDailyLimit) || liveDailyLimit < 0 || liveDailyLimit > 10000) {
    throw new ConfigError('FIELDWORK_SEARCH_DAILY_LIMIT must be an integer from 0 to 10000.');
  }

  const database = previewBridge ? ':memory:' : (env.FIELDWORK_DB_PATH || resolve(root, '.data', 'workspace.sqlite'));
  const store = createStore(database);
  let server, intakeServer, cleanup, closing;
  const close = () => {
    clearInterval(cleanup);
    return closing ??= Promise.all([server, intakeServer].filter(Boolean).map(stop)).then(() => store.close());
  };
  try {
    if (!previewBridge) store.localWorkspace();
    store.purgeExpired();
    const gmail = previewBridge ? undefined : createGmail({
      store, env, compose: env.FIELDWORK_GMAIL_LOCAL_AI === '1' ? suggestEmail : undefined,
    });
    const app = createApp({ store, mode: previewBridge ? 'preview' : 'local', intakeOrigin, liveDailyLimit, gmail });
    server = await listen(app, host, port, 'PORT');
    if (hasIntake) {
      const forms = createApp({ store, mode: 'intake', intakeOrigin });
      intakeServer = await listen(forms, '127.0.0.1', intakePort, 'FIELDWORK_INTAKE_PORT');
    }
    cleanup = setInterval(() => {
      try { store.purgeExpired(); } catch { /* Retry cleanup next minute. */ }
      if (gmail?.configured) gmail.tick().catch(() => {});
    }, 60_000);
    cleanup.unref();
    return {
      address: 'http://' + (host === '::1' ? '[::1]' : host) + ':' + port,
      server, intakeServer, intakeOrigin, close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  try {
    const running = await start();
    console.log('Fieldwork private workspace: ' + running.address + ' (direct loopback only; do not proxy or share this port).');
    if (running.intakeServer) {
      console.log('Forms only: 127.0.0.1:' + running.intakeServer.address().port + ' for ' + running.intakeOrigin);
    }
    let stopping = false;
    function shutdown() {
      if (stopping) return;
      stopping = true;
      const timer = setTimeout(() => {
        running.server.closeAllConnections();
        running.intakeServer?.closeAllConnections();
      }, 3_000);
      timer.unref();
      running.close().catch(() => { process.exitCode = 1; });
    }
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) {
    const message = error instanceof ConfigError || error?.code === 'LEGACY_DATABASE'
      ? error.message : 'Fieldwork couldn’t open its local workspace. Check the database path and permissions.';
    console.error(message);
    process.exitCode = 1;
  }
}
