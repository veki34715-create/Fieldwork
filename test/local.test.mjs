import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApp, start } from '../server/index.mjs';
import { createStore } from '../server/store.mjs';
import { clientFor, startFixture } from './fixture.mjs';

test('default configuration opens only a private workspace with optional providers off', async t => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const client = clientFor(fixture.base);
  const { value: session } = await client('/api/session');
  assert.equal(session.mode, 'local');
  assert.equal(session.user.demo, false);
  assert.equal(session.intakeOrigin, null);
  const { value: gmail } = await client('/api/gmail');
  assert.equal(gmail.mail.configured, false);
  assert.equal(gmail.mail.connected, false);
  assert.equal(gmail.mail.auto, false);
  assert.deepEqual(gmail.drafts, []);
});

test('preview always uses a disposable demo; a session change cannot open the owner workspace', async t => {
  const fixture = await startFixture({ preview: true });
  t.after(() => fixture.close());
  const client = clientFor(fixture.base);
  const { value: session } = await client('/api/session');
  assert.equal(session.mode, 'preview');
  assert.equal(session.user.demo, true);
  assert.equal(session.intakeOrigin, null);
  assert.equal((await client('/api/gmail')).status, 404);
  assert.equal((await client('/api/logout', { method: 'POST', body: {} })).status, 200);
  const next = (await client('/api/session')).value;
  assert.equal(next.user.demo, true);
  assert.notEqual(next.user.id, session.user.id);
});

test('neither listener silently takes over an existing login-protected database', () => {
  const store = createStore();
  try {
    const saved = store.newAccount({ email: 'previous-owner@example.test', passwordHash: 'synthetic-only' });
    const campaign = store.newCampaign(saved.id, { state: 'published', slug: 'private-test' });
    for (const settings of [{}, { mode: 'intake', intakeOrigin: 'https://forms.example.test' }]) {
      assert.throws(() => createApp({ store, ...settings }), { code: 'LEGACY_DATABASE' });
    }
    assert.equal(store.findCampaign(saved.id, campaign.id).slug, 'private-test');
  } finally { store.close(); }
});

test('opening a legacy database fails before changing the file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fieldwork-legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = join(dir, 'fieldwork.sqlite');
  const previous = new DatabaseSync(filename);
  try {
    previous.exec(`
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT,
        created_at TEXT NOT NULL, expires_at INTEGER, demo INTEGER NOT NULL
      ) STRICT;
      INSERT INTO accounts VALUES ('legacy', 'owner@example.test', 'fixture-only', '2026-01-01', NULL, 0);
    `);
  } finally { previous.close(); }
  const snapshot = await readFile(filename);
  assert.throws(() => createStore(filename), { code: 'LEGACY_DATABASE' });
  assert.deepEqual(await readFile(filename), snapshot);
});

test('unsafe or incomplete listener combinations are rejected before startup', async () => {
  const check = (settings, pattern) => assert.rejects(start({
    env: { PORT: '4173', FIELDWORK_DB_PATH: ':memory:', ...settings },
  }), pattern);
  // An invalid port is a second barrier against a wildcard bind, even on regression.
  await check({ HOST: '0.0.0.0', PORT: '65536' }, /HOST/);
  await check({ PUBLIC_ORIGIN: 'https://old.example.test' }, /PUBLIC_ORIGIN/);
  await check({ FIELDWORK_INTAKE_PORT: '4174' }, /FIELDWORK_INTAKE_ORIGIN/);
  await check({ FIELDWORK_INTAKE_ORIGIN: 'https://forms.example.test' }, /FIELDWORK_INTAKE_PORT/);
  await check({ FIELDWORK_INTAKE_PORT: '4173', FIELDWORK_INTAKE_ORIGIN: 'https://forms.example.test' }, /different/);
  for (const origin of ['http://forms.example.test', 'https://forms.example.test/admin', 'http://127.0.0.1:4173']) {
    await check({ FIELDWORK_INTAKE_PORT: '4174', FIELDWORK_INTAKE_ORIGIN: origin }, /FIELDWORK_INTAKE_ORIGIN/);
  }
});
