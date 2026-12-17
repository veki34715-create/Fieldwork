import { mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export class StoreConflict extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function legacyDatabase() {
  return Object.assign(new Error(
    'Fieldwork cannot open a legacy account database without sign-in. Keep it with the original app and choose a new FIELDWORK_DB_PATH.'
  ), { code: 'LEGACY_DATABASE' });
}

export function createStore(location = ':memory:') {
  if (location !== ':memory:') {
    location = resolve(location);
    mkdirSync(dirname(location), { recursive: true, mode: 0o700 });
    closeSync(openSync(location, 'a', 0o600));
  }
  const db = new DatabaseSync(location, { enableDoubleQuotedStringLiterals: false });
  // Refuse the original sign-in database before changing its schema or
  // journal mode. No user or credential values are needed for this check.
  try {
    const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
    if (hasTable.get('accounts') && !hasTable.get('local_workspace') &&
        db.prepare('SELECT 1 FROM accounts WHERE demo=0 LIMIT 1').get()) {
      throw legacyDatabase();
    }
  } catch (error) {
    db.close();
    throw error;
  }
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT,
      created_at TEXT NOT NULL, expires_at INTEGER,
      demo INTEGER NOT NULL CHECK(demo IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS local_workspace (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      owner_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner_id);
    CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS campaigns (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      slug TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK(state IN ('draft', 'published')),
      content TEXT NOT NULL CHECK(json_valid(content)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS campaigns_owner ON campaigns(owner_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      email TEXT NOT NULL, stage TEXT NOT NULL CHECK(stage IN ('new', 'contacted', 'qualified', 'won', 'archived')),
      notes TEXT NOT NULL DEFAULT '', content TEXT NOT NULL CHECK(json_valid(content)), created_at TEXT NOT NULL,
      UNIQUE(campaign_id, email)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS leads_campaign ON leads(campaign_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS gmail_accounts (
      owner TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      secret TEXT NOT NULL, label TEXT NOT NULL DEFAULT 'Fieldwork',
      auto INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE TABLE IF NOT EXISTS gmail_queue (
      owner TEXT NOT NULL REFERENCES gmail_accounts(owner) ON DELETE CASCADE,
      message TEXT NOT NULL, lead TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      data TEXT NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'suggested',
      PRIMARY KEY(owner,message)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS gmail_queue_recent ON gmail_queue(owner,created DESC);
    CREATE TABLE IF NOT EXISTS outreach_attempts (
      owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      recipient_hash TEXT NOT NULL, created INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('uncertain','sent')),
      PRIMARY KEY(owner,recipient_hash)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS outreach_daily ON outreach_attempts(owner,created);
    CREATE TABLE IF NOT EXISTS provider_budget (
      utc_day TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, used INTEGER NOT NULL CHECK(used > 0)
    ) STRICT;
  `);

  const statements = Object.fromEntries(Object.entries({
    newAccount: 'INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING',
    deleteDemo: 'DELETE FROM accounts WHERE id = ? AND demo = 1',
    newSession: 'INSERT INTO sessions VALUES (?, ?, ?)',
    findSession: `SELECT a.id, a.email, a.demo
      FROM accounts a JOIN sessions s ON a.id = s.owner_id
      WHERE s.token_hash = ? AND s.expires_at > ?
      AND (a.expires_at IS NULL OR a.expires_at > ?)`,
    deleteSession: 'DELETE FROM sessions WHERE token_hash = ?',
    expireSessions: 'DELETE FROM sessions WHERE expires_at <= ?',
    expireDemos: 'DELETE FROM accounts WHERE demo = 1 AND expires_at <= ?',
    expireProviderBudget: 'DELETE FROM provider_budget WHERE expires_at <= ?',
    chargeProviderBudget: `INSERT INTO provider_budget VALUES (?, ?, 1)
      ON CONFLICT(utc_day) DO UPDATE SET used = used + 1 WHERE used < ?`,
    countCampaigns: 'SELECT COUNT(*) AS count FROM campaigns WHERE owner_id = ?',
    listCampaigns: 'SELECT * FROM campaigns WHERE owner_id = ? ORDER BY updated_at DESC, id',
    findCampaign: 'SELECT * FROM campaigns WHERE owner_id = ? AND id = ?',
    activeForm: `SELECT c.*, a.demo FROM campaigns c JOIN accounts a ON c.owner_id = a.id
      WHERE c.slug = ? AND c.state = 'published'
      AND ((a.demo = 0 AND EXISTS (SELECT 1 FROM local_workspace WHERE owner_id = a.id))
        OR (a.demo = 1 AND a.id = ? AND a.expires_at > ?))`,
    duplicateSlug: 'SELECT 1 FROM campaigns WHERE slug = ? AND id != ?',
    newCampaign: `INSERT INTO campaigns VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(slug) DO NOTHING`,
    updateCampaign: `UPDATE campaigns SET slug = ?, state = ?, content = ?, updated_at = ?
      WHERE id = ? AND owner_id = ?`,
    countLeads: `SELECT COUNT(*) AS count FROM leads l JOIN campaigns c ON c.id = l.campaign_id
      WHERE c.owner_id = (SELECT owner_id FROM campaigns WHERE id = ?)`,
    hasLead: 'SELECT 1 FROM leads WHERE campaign_id = ? AND email = ?',
    newLead: `INSERT INTO leads (id, campaign_id, email, stage, notes, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(campaign_id, email) DO NOTHING`,
    listLeads: `SELECT l.*, a.demo FROM leads l JOIN campaigns c ON l.campaign_id = c.id
      JOIN accounts a ON c.owner_id = a.id
      WHERE c.owner_id = ? ORDER BY l.created_at DESC, l.id`,
    campaignLeads: `SELECT l.*, a.demo FROM leads l JOIN campaigns c ON l.campaign_id = c.id
      JOIN accounts a ON c.owner_id = a.id
      WHERE c.owner_id = ? AND c.id = ? ORDER BY l.created_at DESC, l.id`,
    findLead: `SELECT l.*, a.demo FROM leads l JOIN campaigns c ON l.campaign_id = c.id
      JOIN accounts a ON c.owner_id = a.id WHERE c.owner_id = ? AND l.id = ?`,
    updateLead: `UPDATE leads SET stage = ?, notes = ?
      WHERE id = ? AND campaign_id IN (SELECT id FROM campaigns WHERE owner_id = ?)`,
    deleteLead: `DELETE FROM leads
      WHERE id = ? AND campaign_id IN (SELECT id FROM campaigns WHERE owner_id = ?)`,
  }).map(([key, sql]) => [key, db.prepare(sql)]));

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function account(row) {
    return row && { id: row.id, email: row.email, demo: Boolean(row.demo) };
  }

  function campaign(row) {
    return row && {
      ...JSON.parse(row.content), id: row.id, slug: row.slug, state: row.state,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  function lead(row) {
    return row && {
      ...JSON.parse(row.content), id: row.id, campaignId: row.campaign_id, email: row.email,
      stage: row.stage, notes: row.notes, createdAt: row.created_at, demo: Boolean(row.demo),
    };
  }

  function newAccount({ email, passwordHash = null, expiresAt = null, demo = false }) {
    const id = randomUUID();
    const result = statements.newAccount.run(id, email, passwordHash, isoNow(), expiresAt, Number(demo));
    if (!result.changes) throw new StoreConflict('EMAIL_EXISTS');
    return { id, email, demo };
  }

  // This is an internal data partition, not a sign-in. Never silently adopt a
  // legacy account (including a single user) or expose its forms or mailbox.
  function localWorkspace() {
    return transaction(() => {
      const users = db.prepare(`SELECT a.id, a.demo, a.expires_at, a.password_hash IS NOT NULL AS credentials, w.singleton
        FROM accounts a LEFT JOIN local_workspace w ON a.id = w.owner_id
        WHERE a.demo = 0 LIMIT 2`).all();
      if (users.length === 0) {
        const owner = newAccount({ email: 'workspace@fieldwork.invalid' });
        db.prepare('INSERT INTO local_workspace VALUES (1, ?)').run(owner.id);
        return { id: owner.id, demo: false };
      }
      const [owner] = users;
      if (users.length !== 1 || owner.singleton !== 1 || owner.credentials || owner.expires_at !== null) {
        throw legacyDatabase();
      }
      return { id: owner.id, demo: false };
    });
  }

  function newCampaign(ownerId, { slug, state = 'draft', ...content }) {
    if (statements.countCampaigns.get(ownerId).count >= 40) throw new StoreConflict('CAMPAIGN_LIMIT');
    const id = randomUUID();
    const now = isoNow();
    const result = statements.newCampaign.run(id, ownerId, slug, state, JSON.stringify(content), now, now);
    if (!result.changes) throw new StoreConflict('SLUG_EXISTS');
    return campaign(statements.findCampaign.get(ownerId, id));
  }

  function newLead(campaignId, { email, stage = 'new', notes = '', createdAt = isoNow(), ...content }) {
    if (statements.hasLead.get(campaignId, email)) return false;
    if (statements.countLeads.get(campaignId).count >= 1_000) throw new StoreConflict('LEAD_LIMIT');
    return Boolean(statements.newLead.run(randomUUID(), campaignId, email, stage, notes, JSON.stringify(content), createdAt).changes);
  }

  return {
    close: () => db.close(),
    gmailAccount: (id) => db.prepare('SELECT * FROM gmail_accounts WHERE owner=?').get(id),
    gmailConnect(id, secret) {
      transaction(() => {
        db.prepare('DELETE FROM gmail_accounts WHERE owner=?').run(id);
        db.prepare('INSERT INTO gmail_accounts(owner,secret) VALUES(?,?)').run(id,secret);
      });
    },
    gmailDisconnect: (id) => db.prepare('DELETE FROM gmail_accounts WHERE owner=?').run(id),
    gmailSettings: (id, label, auto) => db.prepare('UPDATE gmail_accounts SET label=?, auto=? WHERE owner=?').run(label, Number(auto), id),
    gmailChecked: (id,status,at=Date.now()) => db.prepare('UPDATE gmail_accounts SET checked=?,status=? WHERE owner=?').run(at,status,id),
    gmailDue: (before) => db.prepare('SELECT owner FROM gmail_accounts WHERE auto=1 AND checked<? ORDER BY checked LIMIT 4').all(before),
    gmailList: (id) => db.prepare('SELECT * FROM gmail_queue WHERE owner=? ORDER BY created DESC LIMIT 25').all(id),
    gmailPrune: (id, before) => db.prepare('DELETE FROM gmail_queue WHERE owner=? AND created<?').run(id,before),
    gmailGet: (id,msg) => db.prepare('SELECT * FROM gmail_queue WHERE owner=? AND message=?').get(id,msg),
    gmailAdd: (id,msg,leadId,data,at) => db.prepare('INSERT INTO gmail_queue(owner,message,lead,data,created) VALUES(?,?,?,?,?) ON CONFLICT(owner,message) DO NOTHING').run(id,msg,leadId,data,at).changes,
    gmailState: (id,msg,from,to) => db.prepare('UPDATE gmail_queue SET state=? WHERE owner=? AND message=? AND state=?').run(to,id,msg,from).changes,
    newAccount,
    localWorkspace,
    newSession: (tokenHash, id, expiresAt) => { statements.newSession.run(tokenHash, id, expiresAt); },
    findSession: (tokenHash) => account(statements.findSession.get(tokenHash, Date.now(), Date.now())),
    deleteSession: (tokenHash) => { statements.deleteSession.run(tokenHash); },
    purgeExpired(now = Date.now()) {
      transaction(() => {
        statements.expireSessions.run(now);
        statements.expireDemos.run(now);
        statements.expireProviderBudget.run(now);
        db.prepare('DELETE FROM gmail_queue WHERE created < ?').run(now-30*86400000);
      });
    },
    deleteDemo(id) {
      if (id) statements.deleteDemo.run(id);
    },
    getOutreachAttempt: (owner,hash) => db.prepare('SELECT state FROM outreach_attempts WHERE owner=? AND recipient_hash=?').get(owner,hash),
    reserveOutreachAttempt(owner,hash,time=Date.now()) {
      return transaction(() => {
        if(db.prepare('SELECT 1 FROM outreach_attempts WHERE owner=? AND recipient_hash=?').get(owner,hash))return 'duplicate';
        if(db.prepare('SELECT count(*) AS n FROM outreach_attempts WHERE owner=? AND created>=?').get(owner,time-86400000).n>=5)return 'limit';
        db.prepare("INSERT INTO outreach_attempts VALUES(?,?,?,'uncertain')").run(owner,hash,time);
        return 'reserved';
      });
    },
    confirmOutreachAttempt: (owner,hash) => db.prepare("UPDATE outreach_attempts SET state='sent' WHERE owner=? AND recipient_hash=?").run(owner,hash),
    reserveLiveDiscovery(limit, time = Date.now()) {
      if (limit <= 0) return false;
      const day = new Date(time).toISOString().slice(0, 10);
      const expiry = Math.floor(time / 86400000 + 1) * 86400000;
      return Boolean(statements.chargeProviderBudget.run(day, expiry, limit).changes);
    },
    newDemo({ email, tokenHash, expiresAt, campaignData, leadData }) {
      return transaction(() => {
        const owner = newAccount({ email, demo: true, expiresAt });
        const saved = newCampaign(owner.id, campaignData);
        for (const sample of leadData) newLead(saved.id, sample);
        statements.newSession.run(tokenHash, owner.id, expiresAt);
        return owner;
      });
    },
    newCampaign,
    listCampaigns: (ownerId) => statements.listCampaigns.all(ownerId).map(campaign),
    findCampaign: (ownerId, id) => campaign(statements.findCampaign.get(ownerId, id)),
    updateCampaign(ownerId, id, { slug, state, ...content }) {
      if (!statements.findCampaign.get(ownerId, id)) return null;
      if (statements.duplicateSlug.get(slug, id)) throw new StoreConflict('SLUG_EXISTS');
      statements.updateCampaign.run(slug, state, JSON.stringify(content), isoNow(), id, ownerId);
      return campaign(statements.findCampaign.get(ownerId, id));
    },
    findForm(slug, ownerId = '') {
      const row = statements.activeForm.get(slug, ownerId, Date.now());
      return row && { campaign: campaign(row), demo: Boolean(row.demo) };
    },
    newLead,
    listLeads: (ownerId, campaignId) => (
      campaignId ? statements.campaignLeads.all(ownerId, campaignId) : statements.listLeads.all(ownerId)
    ).map(lead),
    findLead: (ownerId, id) => lead(statements.findLead.get(ownerId, id)),
    updateLead(ownerId, id, { stage, notes }) {
      const result = statements.updateLead.run(stage, notes, id, ownerId);
      return result.changes ? lead(statements.findLead.get(ownerId, id)) : null;
    },
    deleteLead: (ownerId, id) => Boolean(statements.deleteLead.run(id, ownerId).changes),
  };
}

function isoNow() {
  return new Date().toISOString();
}
