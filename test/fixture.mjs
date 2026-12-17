import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));

async function freePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve, reject) => {
    socket.close(error => error ? reject(error) : resolve());
  });
  return port;
}

export async function startFixture({ intake = false, preview = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'fieldwork-test-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let intakePort;
  if (intake) {
    do { intakePort = await freePort(); } while (intakePort === port);
  }
  const intakeBase = intake ? `http://127.0.0.1:${intakePort}` : null;
  // Intentionally do not inherit API credentials, global Node options, or proxies.
  const env = Object.fromEntries(
    ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']
      .filter(key => process.env[key] !== undefined)
      .map(key => [key, process.env[key]])
  );
  let child;
  let closed;
  let logs;
  async function stop() {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const timeout = setTimeout(() => child.kill('SIGKILL'), 2500);
    timeout.unref();
    try { await closed; } finally { clearTimeout(timeout); }
  }
  async function start() {
    logs = '';
    const args = preview ? ['server/dev.mjs', '--host', '127.0.0.1', '--port', String(port), '--strictPort'] : ['server/index.mjs'];
    child = spawn(process.execPath, args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...env,
        HOST: '127.0.0.1',
        PORT: String(port),
        FIELDWORK_DB_PATH: join(dir, 'fieldwork.sqlite'),
        ...(intake && { FIELDWORK_INTAKE_PORT: String(intakePort), FIELDWORK_INTAKE_ORIGIN: intakeBase }),
        NODE_ENV: 'test',
      },
    });
    let processError;
    child.on('error', error => { processError = error; });
    closed = new Promise(resolve => child.once('close', resolve));
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => { logs = (logs + chunk).slice(-6000); });
    }
    const deadline = Date.now() + 12000;
    let last = 'no readiness response';
    while (Date.now() < deadline) {
      if (processError || child.exitCode !== null || child.signalCode !== null) break;
      try {
        for (const origin of [base, intakeBase].filter(Boolean)) {
          const response = await fetch(`${origin}/base.css`, { signal: AbortSignal.timeout(600) });
          await response.arrayBuffer();
          if (!response.ok) throw new Error(`GET /base.css returned HTTP ${response.status}`);
        }
        return;
      } catch (error) {
        last = error.cause?.code || error.name;
      }
      await sleep(45);
    }
    throw new Error(`Fixture did not start at ${base}. ${processError?.message || last}\n${logs}`);
  }
  async function close() {
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
  try {
    await start();
    return {
      base,
      intakeBase,
      close,
      async restart() {
        await stop();
        await start();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

// Use a literal request target so fetch cannot normalize dot segments or replace Host.
export async function rawRequest(base, path, { method = 'GET', headers = {}, body } = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const request = httpRequest({ hostname, port, path, method, headers, signal: AbortSignal.timeout(5000) }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({ status: response.statusCode, headers: response.headers, value: Buffer.concat(chunks).toString('utf8') });
      } catch (error) { reject(error); }
    });
    request.on('error', reject);
    request.end(body);
  });
}

export function clientFor(base) {
  let cookie;
  return async function request(path, { method = 'GET', body, origin = base } = {}) {
    const headers = new Headers();
    if (cookie) headers.set('cookie', cookie);
    if (!['GET', 'HEAD'].includes(method) && origin) headers.set('origin', origin);
    if (body !== undefined) headers.set('content-type', 'application/json');
    const response = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';', 1)[0];
    const value = response.headers.get('content-type')?.includes('application/json')
      ? await response.json()
      : await response.text();
    return { status: response.status, headers: response.headers, value };
  };
}
