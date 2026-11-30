'use strict';
/*
 * Corporate Brilliance Global — Clients and Employee Tasks Management
 * Zero-dependency Node.js server (Node 22.13+): node:http, node:sqlite, node:crypto.
 *
 * Roles
 *   owner   — sees and manages everyone, every client and every task
 *   partner — sees business tasks of his own staff, tasks he assigned or is listed on, and all clients;
 *             staff report to a partner (version 2.4 merged the former manager role into partner)
 *   staff   — sees only his own tasks and the clients assigned to him
 * Every rule below is enforced here on the server, never only in the browser.
 *
 * Client portal passwords (FBR, PRA, SRB, KPRA, BRA, SECP) are encrypted with AES-256-GCM
 * using a key derived from the CRED_KEY environment variable. Every reveal is logged.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'cbg.db');
const PUBLIC_DIR = path.join(__dirname, 'public');
const TZ = process.env.TZ_NAME || 'Asia/Karachi';
const SESSION_DAYS = 7;
const COOKIE = 'cbg_sid';
const AUTHORITIES = ['FBR', 'PRA', 'SRB', 'KPRA', 'BRA', 'SECP'];
const ENTITY_TYPES = ['Individual', 'AOP', 'Company', 'Other'];

/* ------------------------------------------------------------------ DB */
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL CHECK (role IN ('owner','partner','manager','staff')),
  manager_id    INTEGER REFERENCES users(id),
  active        INTEGER NOT NULL DEFAULT 1,
  must_change   INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  deleted       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tasks (
  id           INTEGER PRIMARY KEY,
  title        TEXT NOT NULL,
  notes        TEXT NOT NULL DEFAULT '',
  priority     TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
  due          TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  progress     TEXT NOT NULL DEFAULT '',
  assignee_id  INTEGER NOT NULL REFERENCES users(id),
  created_by   INTEGER NOT NULL REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  updated_by   INTEGER REFERENCES users(id),
  done_at      INTEGER
);
CREATE INDEX IF NOT EXISTS tasks_assignee ON tasks(assignee_id);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS categories (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS clients (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,
  code           TEXT NOT NULL DEFAULT '',
  entity_type    TEXT NOT NULL DEFAULT 'Company',
  ntn            TEXT NOT NULL DEFAULT '',
  strn           TEXT NOT NULL DEFAULT '',
  cnic           TEXT NOT NULL DEFAULT '',
  contact_person TEXT NOT NULL DEFAULT '',
  phone          TEXT NOT NULL DEFAULT '',
  email          TEXT NOT NULL DEFAULT '',
  notes          TEXT NOT NULL DEFAULT '',
  manager_id     INTEGER REFERENCES users(id),
  active         INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS client_staff (
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (client_id, user_id)
);
CREATE TABLE IF NOT EXISTS client_logins (
  client_id  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  authority  TEXT NOT NULL,
  login_id   TEXT NOT NULL DEFAULT '',
  secret_enc TEXT NOT NULL DEFAULT '',
  pin_enc    TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  PRIMARY KEY (client_id, authority)
);
CREATE TABLE IF NOT EXISTS secret_views (
  id        INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  authority TEXT NOT NULL,
  user_id   INTEGER NOT NULL REFERENCES users(id),
  viewed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS recurring (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  client_id   INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  assignee_id INTEGER NOT NULL REFERENCES users(id),
  frequency   TEXT NOT NULL CHECK (frequency IN ('weekly','monthly','quarterly','annual')),
  due_day     INTEGER NOT NULL,
  due_month   INTEGER,
  months      TEXT NOT NULL DEFAULT '',
  lead_days   INTEGER NOT NULL DEFAULT 10,
  priority    TEXT NOT NULL DEFAULT 'high',
  notes       TEXT NOT NULL DEFAULT '',
  active      INTEGER NOT NULL DEFAULT 1,
  last_due    TEXT NOT NULL DEFAULT '',
  created_by  INTEGER NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL
);
`);
// Upgrade an existing tasks table from version 1 without losing data
{
  const cols = db.prepare('PRAGMA table_info(tasks)').all().map(c => c.name);
  const add = (c, def) => { if (!cols.includes(c)) db.exec(`ALTER TABLE tasks ADD COLUMN ${c} ${def}`); };
  add('category_id', 'INTEGER REFERENCES categories(id) ON DELETE SET NULL');
  add('client_id', 'INTEGER REFERENCES clients(id) ON DELETE SET NULL');
  add('recurring_id', 'INTEGER REFERENCES recurring(id) ON DELETE SET NULL');
  add('period', "TEXT NOT NULL DEFAULT ''");
  add('visibility', "TEXT NOT NULL DEFAULT 'business'");
  // Version 2.15: personal tasks have their own categories and projects, private to the person who made them
  db.exec(`CREATE TABLE IF NOT EXISTS personal_categories (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL COLLATE NOCASE, UNIQUE(user_id, name));
           CREATE TABLE IF NOT EXISTS personal_projects (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL COLLATE NOCASE, UNIQUE(user_id, name));`);
  add('pcat_id', 'INTEGER REFERENCES personal_categories(id) ON DELETE SET NULL');
  add('project_id', 'INTEGER REFERENCES personal_projects(id) ON DELETE SET NULL');
  // Version 2.18: every status change is logged; reopening a done task needs a reason
  db.exec(`CREATE TABLE IF NOT EXISTS task_status_log (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
             user_id INTEGER NOT NULL REFERENCES users(id), at INTEGER NOT NULL, from_status TEXT NOT NULL, to_status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '');
           CREATE INDEX IF NOT EXISTS task_status_log_task ON task_status_log(task_id);`);
  // Version 2.19: client portal. Client logins are kept apart from staff logins, with their own sessions.
  db.exec(`CREATE TABLE IF NOT EXISTS portal_accounts (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
             name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1,
             created_by INTEGER REFERENCES users(id), created_at INTEGER NOT NULL, last_login INTEGER);
           CREATE TABLE IF NOT EXISTS portal_access (account_id INTEGER NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
             client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE, PRIMARY KEY (account_id, client_id));
           CREATE TABLE IF NOT EXISTS portal_sessions (token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);`);
  add('client_note', "TEXT NOT NULL DEFAULT ''");
  add('client_note_at', 'INTEGER');
  // Version 2.22: a task can be put on hold while the client sends what is needed
  add('on_hold', 'INTEGER NOT NULL DEFAULT 0');
  add('hold_since', 'INTEGER');
  add('hold_note', "TEXT NOT NULL DEFAULT ''");
  db.exec(`CREATE TABLE IF NOT EXISTS task_requests (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
             text TEXT NOT NULL, created_by INTEGER REFERENCES users(id), created_at INTEGER NOT NULL,
             client_sent_at INTEGER, received_at INTEGER, received_by INTEGER REFERENCES users(id));
           CREATE INDEX IF NOT EXISTS task_requests_task ON task_requests(task_id);`);
  // Version 2.24: clients can ask for new work from their portal
  add('client_request_by', 'INTEGER REFERENCES portal_accounts(id) ON DELETE SET NULL');
  add('client_request_text', "TEXT NOT NULL DEFAULT ''");
  add('request_triaged', 'INTEGER NOT NULL DEFAULT 0'); // set once a partner has assigned the client's request
  db.exec('CREATE INDEX IF NOT EXISTS tasks_client ON tasks(client_id)');
  const rcols = db.prepare('PRAGMA table_info(recurring)').all().map(c => c.name);
  if (!rcols.includes('partner_ids')) db.exec("ALTER TABLE recurring ADD COLUMN partner_ids TEXT NOT NULL DEFAULT ''");
}
// Version 2.3: allow the 'partner' role. SQLite can't change a CHECK rule in place, so rebuild users keeping every row and id.
{
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().sql;
  if (!sql.includes("'partner'")) {
    const hasDeleted = db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'deleted');
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(`CREATE TABLE users_new (
        id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, name TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '', role TEXT NOT NULL CHECK (role IN ('owner','partner','manager','staff')),
        manager_id INTEGER REFERENCES users(id), active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`);
      db.exec(`INSERT INTO users_new (id,username,password_hash,name,title,role,manager_id,active,must_change,created_at,deleted)
               SELECT id,username,password_hash,name,title,role,manager_id,active,must_change,created_at,${hasDeleted ? 'deleted' : '0'} FROM users`);
      db.exec('DROP TABLE users');
      db.exec('ALTER TABLE users_new RENAME TO users');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
    console.log('Database upgraded: partner role added.');
  }
}
// Version 2.4: the manager role is retired; every manager becomes a partner and keeps their staff and clients.
{
  const r = db.prepare("UPDATE users SET role = 'partner' WHERE role = 'manager'").run();
  if (r.changes) console.log(`Database upgraded: ${r.changes} manager(s) are now partners.`);
}
// Version 2.9: international clients. They carry country and tax ID, and only the people in client_access (plus the owner) can see them.
{
  const cols = db.prepare('PRAGMA table_info(clients)').all().map(c => c.name);
  if (!cols.includes('scope')) db.exec("ALTER TABLE clients ADD COLUMN scope TEXT NOT NULL DEFAULT 'local'");
  if (!cols.includes('country')) db.exec("ALTER TABLE clients ADD COLUMN country TEXT NOT NULL DEFAULT ''");
  if (!cols.includes('tax_id')) db.exec("ALTER TABLE clients ADD COLUMN tax_id TEXT NOT NULL DEFAULT ''");
  // Version 2.12: company capital, and recurring tasks for several people
  if (!cols.includes('authorized_capital')) db.exec("ALTER TABLE clients ADD COLUMN authorized_capital TEXT NOT NULL DEFAULT ''");
  if (!cols.includes('paid_up_capital')) db.exec("ALTER TABLE clients ADD COLUMN paid_up_capital TEXT NOT NULL DEFAULT ''");
  // Version 2.17: remember who added a client, so staff can keep editing the clients they add
  if (!cols.includes('created_by')) db.exec('ALTER TABLE clients ADD COLUMN created_by INTEGER');
  const rc = db.prepare('PRAGMA table_info(recurring)').all().map(c => c.name);
  if (!rc.includes('assignee_ids')) { db.exec("ALTER TABLE recurring ADD COLUMN assignee_ids TEXT NOT NULL DEFAULT ''"); db.exec('UPDATE recurring SET assignee_ids = CAST(assignee_id AS TEXT)'); }
}
// Version 2.23: weekly recurring tasks. Rebuild recurring with the wider frequency rule, keeping every column, row and id.
{
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'recurring'").get().sql;
  if (!sql.includes("'weekly'")) {
    const newSql = sql.replace(/CHECK\s*\(\s*frequency\s+IN\s*\(\s*'monthly'\s*,\s*'quarterly'\s*,\s*'annual'\s*\)\s*\)/, "CHECK (frequency IN ('weekly','monthly','quarterly','annual'))")
      .replace(/^CREATE TABLE\s+"?recurring"?/, 'CREATE TABLE recurring_new');
    if (newSql === sql || !newSql.includes("'weekly'") || !newSql.startsWith('CREATE TABLE recurring_new')) throw new Error('Could not upgrade the recurring table for weekly tasks.');
    const cols = db.prepare('PRAGMA table_info(recurring)').all().map(c => c.name).join(',');
    const before = db.prepare('SELECT COUNT(*) n FROM recurring').get().n;
    db.exec('PRAGMA foreign_keys = OFF'); db.exec('BEGIN');
    try {
      db.exec(newSql);
      db.exec(`INSERT INTO recurring_new (${cols}) SELECT ${cols} FROM recurring`);
      if (db.prepare('SELECT COUNT(*) n FROM recurring_new').get().n !== before) throw new Error('Row count changed while upgrading recurring tasks.');
      db.exec('DROP TABLE recurring');
      db.exec('ALTER TABLE recurring_new RENAME TO recurring');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
    console.log('Database upgraded: weekly recurring tasks allowed.');
  }
}
// Version 2.10: staff work on local clients, international clients, or both
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'work_area')) {
  db.exec("ALTER TABLE users ADD COLUMN work_area TEXT NOT NULL DEFAULT 'local'");
  db.exec("UPDATE users SET work_area = 'both' WHERE role <> 'staff'");
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'client_access'").get())
    db.exec("UPDATE users SET work_area = 'both' WHERE id IN (SELECT user_id FROM client_access)");
}
db.exec(`CREATE TABLE IF NOT EXISTS client_access (
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (client_id, user_id)
)`);
// Version 2.11: a task can be assigned to several people. tasks.assignee_id stays as the first (lead) assignee.
db.exec(`CREATE TABLE IF NOT EXISTS task_assignees (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (task_id, user_id)
)`);
db.exec('INSERT OR IGNORE INTO task_assignees (task_id, user_id) SELECT t.id, t.assignee_id FROM tasks t WHERE NOT EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id)');
db.exec(`CREATE TABLE IF NOT EXISTS task_partners (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (task_id, user_id)
)`);
if (db.prepare('SELECT COUNT(*) n FROM categories').get().n === 0) {
  const ins = db.prepare('INSERT INTO categories (name) VALUES (?)');
  for (const c of ['Sales Tax', 'Withholding Tax', 'Income Tax', 'Annex H', 'Provincial Sales Tax', 'SECP / Corporate', 'Bookkeeping', 'Payroll', 'Audit', 'Other']) ins.run(c);
}

/* -------------------------------------------------------- local dates */
function localToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(ymd, n) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const pad = n => String(n).padStart(2, '0');
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* ------------------------------------------------------- client secrets */
const CRED_KEY = process.env.CRED_KEY ? crypto.scryptSync(process.env.CRED_KEY, 'cbg-client-logins-v1', 32) : null;
(function checkKey() {
  if (!CRED_KEY) { console.log('NOTE: CRED_KEY is not set. Saving client portal passwords is switched off.'); return; }
  const fp = crypto.createHash('sha256').update(CRED_KEY).digest('hex').slice(0, 16);
  const row = db.prepare("SELECT value FROM settings WHERE key = 'cred_key_fp'").get();
  if (!row) db.prepare("INSERT INTO settings VALUES ('cred_key_fp', ?)").run(fp);
  else if (row.value !== fp) console.error('WARNING: CRED_KEY differs from the one used to save client passwords. Saved passwords cannot be opened until the original CRED_KEY is restored.');
})();
function encrypt(text) {
  if (!text) return '';
  if (!CRED_KEY) throw new HttpError(503, 'Client passwords are switched off until CRED_KEY is set on the server.');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', CRED_KEY, iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}
function decrypt(blob) {
  if (!blob) return '';
  if (!CRED_KEY) throw new HttpError(503, 'Client passwords are switched off until CRED_KEY is set on the server.');
  try {
    const [, iv, tag, ct] = blob.split(':');
    const d = crypto.createDecipheriv('aes-256-gcm', CRED_KEY, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  } catch { throw new HttpError(500, 'This password can\'t be opened. The server\'s CRED_KEY was changed.'); }
}

/* ------------------------------------------------------------ passwords */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  const [alg, s, k] = String(stored).split('$');
  if (alg !== 'scrypt' || !s || !k) return false;
  const key = Buffer.from(k, 'base64');
  const test = crypto.scryptSync(String(pw), Buffer.from(s, 'base64'), key.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(key, test);
}
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));
function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters.';
  if (pw.length > 128) return 'Password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password needs at least one letter and one number.';
  return null;
}

/* --------------------------------------------------------- first owner */
(function seedOwner() {
  if (db.prepare('SELECT COUNT(*) n FROM users').get().n > 0) return;
  const username = (process.env.OWNER_USERNAME || 'owner').trim();
  let password = process.env.OWNER_PASSWORD; let generated = false;
  if (!password || passwordProblem(password)) { password = 'Cbg-' + crypto.randomBytes(6).toString('base64url') + '7'; generated = true; }
  db.prepare(`INSERT INTO users (username,password_hash,name,title,role,must_change,created_at) VALUES (?,?,?,?, 'owner', 1, ?)`)
    .run(username, hashPassword(password), process.env.OWNER_NAME || 'Owner', 'Owner', Date.now());
  console.log('\n=== Owner account created ===');
  console.log('Login ID :', username);
  console.log('Password :', generated ? password : '(the OWNER_PASSWORD you set)');
  console.log('You will be asked to choose a new password at first sign-in.\n');
})();

/* ------------------------------------------------------------- sessions */
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(sha(token), userId, Date.now() + SESSION_DAYS * 864e5);
  return token;
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { } }
  }
  return out;
}
function sessionUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const row = db.prepare('SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').get(sha(token));
  if (!row || row.expires_at < Date.now() || !row.active) return null;
  return row;
}
const isHttps = req => process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https';
const PORTAL_COOKIE = 'cbg_client';
const cookieStr = (req, name, token, maxAge) => `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}` + (isHttps(req) ? '; Secure' : '');
// Signing in as one kind of account always signs out the other kind in that browser
function setCookie(res, req, token, maxAge) { res.setHeader('Set-Cookie', [cookieStr(req, COOKIE, token, maxAge), cookieStr(req, PORTAL_COOKIE, '', 0)]); }
function setPortalCookie(res, req, token, maxAge) { res.setHeader('Set-Cookie', [cookieStr(req, PORTAL_COOKIE, token, maxAge), cookieStr(req, COOKIE, '', 0)]); }
function portalUser(req) {
  const token = parseCookies(req)[PORTAL_COOKIE];
  if (!token) return null;
  const row = db.prepare('SELECT a.*, s.expires_at FROM portal_sessions s JOIN portal_accounts a ON a.id = s.account_id WHERE s.token_hash = ?').get(sha(token));
  if (!row || row.expires_at < Date.now() || !row.active) return null;
  return row;
}
setInterval(() => { db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()); db.prepare('DELETE FROM portal_sessions WHERE expires_at < ?').run(Date.now()); }, 3600e3).unref();

/* ---------------------------------------------------- login rate limits */
const attempts = new Map();
const limited = key => { const a = attempts.get(key); return a && a.count >= 5 && a.until > Date.now(); };
function fail(key) { const a = attempts.get(key); if (!a || a.until < Date.now()) attempts.set(key, { count: 1, until: Date.now() + 15 * 60e3 }); else a.count++; }

/* ---------------------------------------------------------- permissions */
const publicUser = u => u && ({ id: u.id, username: u.username, name: u.name, title: u.title, role: u.role, managerId: u.manager_id, active: !!u.active, mustChange: !!u.must_change, workArea: u.role === 'staff' ? (u.work_area || 'local') : 'both' });
const WORK_AREAS = ['local', 'intl', 'both'];
const AREA_LABEL = { local: 'local clients only', intl: 'international clients only' };
// A staff member's work area must cover the kind of client the work is for
function checkWorkArea(clientId, userIds) {
  if (!clientId) return;
  const c = db.prepare('SELECT scope FROM clients WHERE id = ?').get(clientId); if (!c) return;
  const kind = c.scope === 'intl' ? 'intl' : 'local';
  for (const uid of new Set(userIds.filter(Boolean))) {
    const u = db.prepare('SELECT name, role, work_area FROM users WHERE id = ?').get(uid);
    if (u && u.role === 'staff' && u.work_area !== 'both' && u.work_area !== kind)
      throw bad(`${u.name} works on ${AREA_LABEL[u.work_area]}. Change their "Works on" setting on People, or choose someone else.`);
  }
}
function teamIds(me) {
  if (me.role === 'owner') return null;
  if (me.role === 'partner' || me.role === 'manager') return [me.id, ...db.prepare("SELECT id FROM users WHERE manager_id = ? AND role = 'staff'").all(me.id).map(r => r.id)];
  return [me.id];
}
function canManageUser(me, target) {
  if (!target || target.deleted) return false;
  if (me.role === 'owner') return true;
  if (me.role === 'partner') return target.role === 'staff' && target.manager_id === me.id;
  return false;
}
/* Clients this person may see
 *   local clients — owner, partners and staff who work on local clients: all (only the owner and the partner in charge edit)
 *   international clients — only the owner and the people listed on the client */
function visibleClientIds(me) {
  if (me.role === 'owner') return null;
  const intl = db.prepare("SELECT ca.client_id id FROM client_access ca JOIN clients c ON c.id = ca.client_id WHERE ca.user_id = ? AND c.scope = 'intl'").all(me.id).map(r => r.id);
  // Every partner, and every staff member whose "Works on" covers local work, sees all local clients (read-only unless in charge)
  const seesLocal = me.role === 'partner' || (me.role === 'staff' && (me.work_area || 'local') !== 'intl');
  const local = seesLocal ? db.prepare("SELECT id FROM clients WHERE scope <> 'intl'").all().map(r => r.id) : [];
  return [...new Set([...local, ...intl])];
}
// Tasks and recurring tasks for an international client are hidden from anyone not listed on that client
function intlCtx(me) {
  return {
    intl: new Set(db.prepare("SELECT id FROM clients WHERE scope = 'intl'").all().map(r => r.id)),
    mine: new Set(db.prepare('SELECT client_id FROM client_access WHERE user_id = ?').all(me.id).map(r => r.client_id)),
  };
}
function intlHidden(me, clientId, ctx) {
  if (me.role === 'owner' || !clientId) return false;
  ctx = ctx || intlCtx(me);
  return ctx.intl.has(clientId) && !ctx.mine.has(clientId);
}
// Everyone working on or following a task for an international client must be listed on that client
function checkIntlPeople(clientId, people) {
  if (!clientId) return;
  const c = db.prepare('SELECT scope, name FROM clients WHERE id = ?').get(clientId);
  if (!c || c.scope !== 'intl') return;
  for (const uid of new Set(people.filter(Boolean))) {
    const u = db.prepare('SELECT name, role FROM users WHERE id = ?').get(uid);
    if (!u || u.role === 'owner') continue;
    if (!db.prepare('SELECT 1 FROM client_access WHERE client_id = ? AND user_id = ?').get(clientId, uid))
      throw bad(`${u.name} can't see the international client ${c.name}. Add them to that client's people first.`);
  }
}
function canSeeClient(me, c) { if (!c) return false; const ids = visibleClientIds(me); return ids === null || ids.includes(c.id); }
function canEditClient(me, c) { return me.role === 'owner' || (me.role === 'partner' && c.manager_id === me.id) || (me.role === 'staff' && c.created_by === me.id); }

/* Task visibility
 *   personal — only the person who created it, nobody else (the owner included)
 *   business — owner: all; anyone: tasks assigned to or created by them;
 *              partner: also tasks they are listed on as an involved partner;
 *              manager: also tasks of their own staff */
function partnerMap() {
  const m = new Map();
  for (const r of db.prepare('SELECT tp.task_id, tp.user_id, u.name FROM task_partners tp JOIN users u ON u.id = tp.user_id ORDER BY u.name').all()) {
    if (!m.has(r.task_id)) m.set(r.task_id, []);
    m.get(r.task_id).push({ id: r.user_id, name: r.name });
  }
  return m;
}
const taskPartners = id => db.prepare('SELECT tp.user_id id, u.name FROM task_partners tp JOIN users u ON u.id = tp.user_id WHERE tp.task_id = ? ORDER BY u.name').all(id);
const ASSIGNEE_ORDER = 'ORDER BY (ta.user_id = t.assignee_id) DESC, u.name';
function assigneeMap() {
  const m = new Map();
  for (const r of db.prepare(`SELECT ta.task_id, ta.user_id, u.name FROM task_assignees ta JOIN users u ON u.id = ta.user_id JOIN tasks t ON t.id = ta.task_id ${ASSIGNEE_ORDER}`).all()) {
    if (!m.has(r.task_id)) m.set(r.task_id, []);
    m.get(r.task_id).push({ id: r.user_id, name: r.name });
  }
  return m;
}
// Everyone a task is assigned to (lead first); cached on the row
function aList(t) {
  if (!t._as || !t._as.length) {
    t._as = db.prepare(`SELECT ta.user_id id, u.name FROM task_assignees ta JOIN users u ON u.id = ta.user_id JOIN tasks t ON t.id = ta.task_id WHERE ta.task_id = ? ${ASSIGNEE_ORDER}`).all(t.id);
    if (!t._as.length) t._as = [{ id: t.assignee_id, name: t.assignee_name || '' }];
  }
  return t._as;
}
const aIds = t => aList(t).map(a => a.id);
function setTaskAssignees(taskId, ids) {
  db.prepare('DELETE FROM task_assignees WHERE task_id = ?').run(taskId);
  const ins = db.prepare('INSERT INTO task_assignees (task_id, user_id) VALUES (?,?)'); for (const id of ids) ins.run(taskId, id);
}
function visibleTask(me, t, partners, ctx) {
  if (!t) return false;
  if (t.visibility === 'personal') return t.created_by === me.id;
  if (intlHidden(me, t.client_id, ctx)) return false;
  if (me.role === 'owner' || aIds(t).includes(me.id) || t.created_by === me.id) return true;
  if (me.role === 'partner') { const team = teamIds(me); return aIds(t).some(id => team.includes(id)) || (partners ?? taskPartners(t.id)).some(p => p.id === me.id); }
  return false;
}
function canEditTask(me, t) {
  if (t.visibility === 'personal') return t.created_by === me.id;
  if (me.role === 'owner' || t.created_by === me.id) return true;
  if (me.role === 'partner' && aIds(t).includes(me.id)) return true; // a partner can pass work given to him on to his staff
  if (me.role === 'partner') { const team = teamIds(me); return aIds(t).some(id => id !== me.id && team.includes(id)); }
  return false;
}
/* Once a task is Done, the people who did it can no longer change its status.
 * Only the owner, or the partner who gave the task, can move it back (with a reason).
 * For a task a staff member added for himself, his partner can. */
function canReopen(me, t) {
  if (t.visibility === 'personal') return t.created_by === me.id;
  if (me.role === 'owner') return true;
  if (me.role !== 'partner') return false;
  const creator = db.prepare('SELECT role FROM users WHERE id = ?').get(t.created_by);
  if (creator && creator.role !== 'staff') return t.created_by === me.id;
  const team = teamIds(me); return aIds(t).some(id => team.includes(id));
}
function reopenedBy(t) {
  const r = db.prepare(`SELECT l.at, l.reason, l.to_status, u.name FROM task_status_log l JOIN users u ON u.id = l.user_id
                        WHERE l.task_id = ? AND l.from_status = 'done' AND l.to_status <> 'done' ORDER BY l.id DESC LIMIT 1`).get(t.id);
  return r ? { at: r.at, reason: r.reason, to: r.to_status, byName: r.name } : null;
}
function requestsOf(taskId) {
  return db.prepare(`SELECT r.*, u.name received_by_name FROM task_requests r LEFT JOIN users u ON u.id = r.received_by WHERE r.task_id = ? ORDER BY r.id`).all(taskId)
    .map(r => ({ id: r.id, text: r.text, createdAt: r.created_at, clientSentAt: r.client_sent_at, receivedAt: r.received_at, receivedByName: r.received_by_name || '' }));
}
function taskOut(t, me, partners) {
  const ps = partners ?? taskPartners(t.id);
  return {
    id: t.id, title: t.title, notes: t.notes, priority: t.priority, due: t.due, status: t.status, progress: t.progress,
    assigneeId: t.assignee_id, assigneeIds: aIds(t), assigneeNames: aList(t).map(a => a.name), assigneeName: aList(t).map(a => a.name).join(', '), createdBy: t.created_by, createdByName: t.creator_name,
    categoryId: t.category_id, categoryName: (t.visibility === 'personal' ? t.pcat_name : t.category_name) || '', clientId: t.client_id, clientName: t.client_name || '',
    personalCategoryId: t.pcat_id ?? null, projectId: t.project_id ?? null, projectName: t.project_name || '',
    recurringId: t.recurring_id, period: t.period, visibility: t.visibility || 'business',
    partnerIds: ps.map(p => p.id), partnerNames: ps.map(p => p.name),
    createdAt: t.created_at, updatedAt: t.updated_at, doneAt: t.done_at, canEdit: canEditTask(me, t),
    canReopen: canReopen(me, t), lastReopen: reopenedBy(t),
    onHold: !!t.on_hold, holdSince: t.hold_since || null, holdNote: t.hold_note || '', requests: t.on_hold ? requestsOf(t.id) : [], clientNote: t.client_note || '', clientNoteAt: t.client_note_at || null, doneByName: t.status === 'done' ? (db.prepare("SELECT u.name FROM task_status_log l JOIN users u ON u.id = l.user_id WHERE l.task_id = ? AND l.to_status = 'done' ORDER BY l.id DESC LIMIT 1").get(t.id)?.name || '') : '',
    canDelete: canDeleteTask(me, t), selfAdded: t.created_by === t.assignee_id && aList(t).length === 1 && !t.client_request_by,
    clientRequest: t.client_request_by ? { by: t.requester_name || 'Client', text: t.client_request_text || '', triaged: !!t.request_triaged } : null,
  };
}
// Deleting stays with the owner, the person who created the task, and the partner over the assignee
function canDeleteTask(me, t) {
  if (me.role === 'staff') return false;
  if (t.visibility === 'personal') return t.created_by === me.id;
  if (me.role === 'owner' || t.created_by === me.id) return true;
  if (me.role !== 'partner' || aIds(t).includes(me.id)) return false;
  const team = teamIds(me); return aIds(t).some(id => team.includes(id));
}
function checkPartners(list, excludeId) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw bad('Partners list is not valid.');
  const ids = [...new Set(list.map(Number))].filter(id => id !== excludeId);
  for (const id of ids) if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND role IN ('partner','owner') AND active = 1 AND deleted = 0").get(id)) throw bad('One of the chosen partners is not active.');
  return ids;
}
function setTaskPartners(taskId, ids) {
  db.prepare('DELETE FROM task_partners WHERE task_id = ?').run(taskId);
  const ins = db.prepare('INSERT INTO task_partners (task_id, user_id) VALUES (?,?)'); for (const id of ids) ins.run(taskId, id);
}
const TASK_SELECT = `SELECT t.*, a.name assignee_name, c.name creator_name, k.name category_name, cl.name client_name, pc.name pcat_name, pp.name project_name, pa.name requester_name FROM tasks t
  JOIN users a ON a.id = t.assignee_id JOIN users c ON c.id = t.created_by LEFT JOIN portal_accounts pa ON pa.id = t.client_request_by
  LEFT JOIN categories k ON k.id = t.category_id LEFT JOIN clients cl ON cl.id = t.client_id
  LEFT JOIN personal_categories pc ON pc.id = t.pcat_id LEFT JOIN personal_projects pp ON pp.id = t.project_id`;

/* ------------------------------------------------------------- helpers */
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = m => new HttpError(400, m);
const str = (v, max, field) => {
  if (v == null) return '';
  if (typeof v !== 'string') throw bad(`${field} must be text.`);
  v = v.trim(); if (v.length > max) throw bad(`${field} is too long (max ${max} characters).`);
  return v;
};
const isDate = v => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v);
const intOrNull = v => (v === '' || v == null) ? null : Number.isInteger(Number(v)) ? Number(v) : NaN;
function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 128 * 1024) { reject(new HttpError(413, 'Request too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); }
      catch { reject(bad('Invalid request body.')); }
    });
    req.on('error', reject);
  });
}
function tx(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }

/* --------------------------------------------------------------- routes */
const routes = [];
const route = (method, pattern, auth, fn) => routes.push({
  method, auth, fn,
  re: new RegExp('^' + pattern.replace(/:auth\b/, '(?<auth>[^/]+)').replace(/:(\w+)/g, '(?<$1>\\d+)') + '$'),
});

/* ---- session ---- */
route('POST', '/api/login', false, async (req, res, body) => {
  const username = str(body.username, 60, 'Login ID'); const password = typeof body.password === 'string' ? body.password : '';
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  const key = ip + '|' + username.toLowerCase();
  if (limited(key)) throw new HttpError(429, 'Too many failed attempts. Wait 15 minutes and try again.');
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  const pa = u ? null : db.prepare('SELECT * FROM portal_accounts WHERE username = ?').get(username); // client portal login
  const acct = u || pa;
  const ok = verifyPassword(password, acct ? acct.password_hash : DUMMY_HASH) && acct && acct.active;
  if (!ok) { fail(key); throw new HttpError(401, 'Login ID or password is incorrect.'); }
  attempts.delete(key);
  if (pa) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO portal_sessions VALUES (?,?,?)').run(sha(token), pa.id, Date.now() + SESSION_DAYS * 864e5);
    db.prepare('UPDATE portal_accounts SET last_login = ? WHERE id = ?').run(Date.now(), pa.id);
    setPortalCookie(res, req, token, SESSION_DAYS * 86400);
    return send(res, 200, { portal: true });
  }
  setCookie(res, req, createSession(u.id), SESSION_DAYS * 86400);
  send(res, 200, { user: publicUser(u) });
});
route('POST', '/api/logout', false, async (req, res) => {
  const ck = parseCookies(req);
  if (ck[COOKIE]) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(ck[COOKIE]));
  if (ck[PORTAL_COOKIE]) db.prepare('DELETE FROM portal_sessions WHERE token_hash = ?').run(sha(ck[PORTAL_COOKIE]));
  setCookie(res, req, '', 0); send(res, 200, { ok: true });
});
route('GET', '/api/me', true, async (req, res, body, me) => send(res, 200, { user: publicUser(me), config: { credsEnabled: !!CRED_KEY, authorities: AUTHORITIES, entityTypes: ENTITY_TYPES, today: localToday() } }));
route('POST', '/api/me/password', true, async (req, res, body, me) => {
  if (!verifyPassword(String(body.current || ''), me.password_hash)) throw bad('Current password is incorrect.');
  const p = passwordProblem(body.next); if (p) throw bad(p);
  if (body.next === body.current) throw bad('Choose a password different from the current one.');
  db.prepare('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?').run(hashPassword(body.next), me.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(me.id, sha(parseCookies(req)[COOKIE]));
  send(res, 200, { ok: true });
});

/* ---- people ---- */
route('GET', '/api/users', true, async (req, res, body, me) => {
  let rows;
  // Partners can assign to anyone, so they see everyone. Managers also see partners, to list them on tasks.
  if (me.role === 'owner' || me.role === 'partner') rows = db.prepare('SELECT * FROM users WHERE deleted = 0 ORDER BY role, name').all();
  else if (me.role === 'manager') rows = db.prepare("SELECT * FROM users WHERE deleted = 0 AND (id = ? OR (manager_id = ? AND role = 'staff') OR (role = 'partner' AND active = 1)) ORDER BY name").all(me.id, me.id);
  else rows = [me];
  send(res, 200, { users: rows.map(publicUser) });
});
route('POST', '/api/users', true, async (req, res, body, me) => {
  if (me.role !== 'owner' && me.role !== 'partner') throw new HttpError(403, 'Only the owner and partners can add people.');
  const name = str(body.name, 80, 'Name'); const username = str(body.username, 40, 'Login ID'); const title = str(body.title, 60, 'Job title');
  const role = me.role === 'owner' ? body.role : 'staff';
  if (!name) throw bad('Enter a name.');
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw bad('Login ID must be 3–40 letters, numbers, dots, dashes or underscores.');
  if (!['partner', 'staff'].includes(role)) throw bad('Role must be partner or staff.');
  const p = passwordProblem(body.password); if (p) throw bad(p);
  let managerId = null;
  if (role === 'staff') {
    managerId = me.role === 'partner' ? me.id : Number(body.managerId);
    if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'partner' AND active = 1 AND deleted = 0").get(managerId)) throw bad('Choose the partner this staff member reports to.');
  }
  if (loginTaken(username)) throw bad('That login ID is already taken.');
  const area = role === 'staff' ? (WORK_AREAS.includes(body.workArea) ? body.workArea : 'local') : 'both';
  const r = db.prepare('INSERT INTO users (username,password_hash,name,title,role,manager_id,must_change,created_at,work_area) VALUES (?,?,?,?,?,?,1,?,?)')
    .run(username, hashPassword(body.password), name, title, role, managerId, Date.now(), area);
  send(res, 201, { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid)) });
});
route('PATCH', '/api/users/:id', true, async (req, res, body, me, params) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(params.id));
  if (!canManageUser(me, target) || (target.id === me.id && me.role !== 'owner')) throw new HttpError(404, 'Person not found.');
  const sets = {};
  if ('name' in body) { const n = str(body.name, 80, 'Name'); if (!n) throw bad('Enter a name.'); sets.name = n; }
  if ('title' in body) sets.title = str(body.title, 60, 'Job title');
  if ('workArea' in body && target.role === 'staff') {
    if (!WORK_AREAS.includes(body.workArea)) throw bad('Choose Local, International or Both.');
    const losing = body.workArea === 'local' ? 'intl' : body.workArea === 'intl' ? 'local' : null;
    if (losing) {
      const open = db.prepare(`SELECT COUNT(*) n FROM task_assignees ta JOIN tasks t ON t.id = ta.task_id JOIN clients c ON c.id = t.client_id WHERE ta.user_id = ? AND t.status <> 'done' AND ${losing === 'intl' ? "c.scope = 'intl'" : "c.scope <> 'intl'"}`).get(target.id).n;
      if (open) throw bad(`${target.name} still has ${open} open ${losing === 'intl' ? 'international' : 'local'} task${open === 1 ? '' : 's'}. Reassign them first.`);
      if (losing === 'intl' && db.prepare('SELECT 1 FROM client_access WHERE user_id = ?').get(target.id)) db.prepare('DELETE FROM client_access WHERE user_id = ?').run(target.id);
    }
    sets.work_area = body.workArea;
  }
  if ('username' in body) {
    const u = str(body.username, 40, 'Login ID');
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(u)) throw bad('Login ID must be 3–40 letters, numbers, dots, dashes or underscores.');
    const ex = db.prepare('SELECT id FROM users WHERE username = ?').get(u);
    if ((ex && ex.id !== target.id) || db.prepare('SELECT 1 FROM portal_accounts WHERE username = ?').get(u)) throw bad('That login ID is already taken.');
    sets.username = u;
  }
  if ('password' in body) { const p = passwordProblem(body.password); if (p) throw bad(p); sets.password_hash = hashPassword(body.password); sets.must_change = 1; }
  if ('active' in body) {
    if (target.id === me.id) throw bad('You cannot deactivate your own account.');
    if (target.role === 'partner' && !body.active && db.prepare('SELECT 1 FROM users WHERE manager_id = ? AND active = 1 AND deleted = 0').get(target.id)) throw bad('Move this partner\'s staff to another partner first.');
    sets.active = body.active ? 1 : 0;
  }
  if ('managerId' in body) {
    if (me.role !== 'owner' || target.role !== 'staff') throw new HttpError(403, 'Only the owner can move staff between partners.');
    const m = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'partner' AND active = 1 AND deleted = 0").get(Number(body.managerId));
    if (!m) throw bad('Choose an active partner.');
    sets.manager_id = m.id;
  }
  const keys = Object.keys(sets);
  if (keys.length) db.prepare(`UPDATE users SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map(k => sets[k]), target.id);
  if ('password' in body || sets.active === 0) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  send(res, 200, { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id)) });
});

// Delete an employee. Open tasks, recurring tasks and clients pass to `transferTo`.
// The record is kept (hidden) so completed tasks and the password access log keep their names.
route('DELETE', '/api/users/:id', true, async (req, res, body, me, params) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(params.id));
  if (!canManageUser(me, target) || target.id === me.id) throw new HttpError(404, 'Person not found.');
  if (target.role === 'owner') throw bad('The owner account cannot be deleted.');
  if (target.role === 'partner' && db.prepare('SELECT 1 FROM users WHERE manager_id = ? AND deleted = 0').get(target.id))
    throw bad('Move this partner\'s staff to another partner first.');
  const n = sql => db.prepare(sql).get(target.id).n;
  // Personal tasks are never handed over; they stay private and hidden.
  const openTasks = n("SELECT COUNT(*) n FROM task_assignees ta JOIN tasks t ON t.id = ta.task_id WHERE ta.user_id = ? AND t.status <> 'done' AND t.visibility = 'business'");
  const rules = db.prepare('SELECT * FROM recurring').all().filter(x => ruleAssignees(x).includes(target.id)).length;
  const managed = n('SELECT COUNT(*) n FROM clients WHERE manager_id = ?');
  const assigned = n('SELECT COUNT(*) n FROM client_staff WHERE user_id = ?');
  let to = null;
  if (openTasks || rules || managed || assigned) {
    to = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1 AND deleted = 0').get(Number(body.transferTo));
    if (!to || to.id === target.id || to.role === 'owner') throw bad('Choose who takes over their open work and clients.');
    const team = teamIds(me);
    if (team && !team.includes(to.id)) throw bad('Choose someone in your own team.');
    if (target.role === 'partner' && to.role !== 'partner') throw bad('Choose another partner to take over.');
  }
  tx(() => {
    if (to) {
      db.prepare("INSERT OR IGNORE INTO task_assignees (task_id, user_id) SELECT ta.task_id, ? FROM task_assignees ta JOIN tasks t ON t.id = ta.task_id WHERE ta.user_id = ? AND t.status <> 'done' AND t.visibility = 'business'").run(to.id, target.id);
      db.prepare("DELETE FROM task_assignees WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE status <> 'done' AND visibility = 'business')").run(target.id);
      db.prepare("UPDATE tasks SET assignee_id = ?, updated_at = ?, updated_by = ? WHERE assignee_id = ? AND status <> 'done' AND visibility = 'business'").run(to.id, Date.now(), me.id, target.id);
      for (const x of db.prepare('SELECT * FROM recurring').all()) {
        const ids = ruleAssignees(x); if (!ids.includes(target.id)) continue;
        const next = [...new Set(ids.map(i => i === target.id ? to.id : i))];
        db.prepare('UPDATE recurring SET assignee_id = ?, assignee_ids = ? WHERE id = ?').run(next[0], next.join(','), x.id);
      }
      if (managed) db.prepare('UPDATE clients SET manager_id = ?, updated_at = ? WHERE manager_id = ?').run(to.id, Date.now(), target.id);
      if (to.role === 'staff') db.prepare('INSERT OR IGNORE INTO client_staff (client_id, user_id) SELECT client_id, ? FROM client_staff WHERE user_id = ?').run(to.id, target.id);
      if (to.role === 'partner') {
        db.prepare("INSERT OR IGNORE INTO task_partners (task_id, user_id) SELECT tp.task_id, ? FROM task_partners tp JOIN tasks t ON t.id = tp.task_id WHERE tp.user_id = ? AND t.status <> 'done'").run(to.id, target.id);
        for (const r of db.prepare("SELECT id, partner_ids FROM recurring WHERE partner_ids <> ''").all()) {
          const ids = r.partner_ids.split(',').map(Number);
          if (ids.includes(target.id)) db.prepare('UPDATE recurring SET partner_ids = ? WHERE id = ?').run([...new Set(ids.map(i => i === target.id ? to.id : i))].join(','), r.id);
        }
      }
    }
    db.prepare("DELETE FROM task_partners WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE status <> 'done')").run(target.id);
    if (to) db.prepare('INSERT OR IGNORE INTO client_access (client_id, user_id) SELECT client_id, ? FROM client_access WHERE user_id = ?').run(to.id, target.id);
    db.prepare('DELETE FROM client_access WHERE user_id = ?').run(target.id);
    db.prepare('DELETE FROM client_staff WHERE user_id = ?').run(target.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    db.prepare('UPDATE users SET deleted = 1, active = 0, username = ? WHERE id = ?').run(`deleted-${target.id}-${target.username}`.slice(0, 60), target.id);
  });
  send(res, 200, { ok: true, moved: { openTasks, rules, clients: managed + assigned }, to: to ? to.name : null });
});

/* ---- personal categories and projects (private to each owner/partner) ---- */
const PERSONAL_KINDS = { categories: ['personal_categories', 'Category', 'category'], projects: ['personal_projects', 'Project', 'project'] };
function personalLists(me) {
  return {
    categories: db.prepare('SELECT id, name FROM personal_categories WHERE user_id = ? ORDER BY name').all(me.id),
    projects: db.prepare('SELECT id, name FROM personal_projects WHERE user_id = ? ORDER BY name').all(me.id),
  };
}
route('GET', '/api/personal', true, async (req, res, body, me) => {
  if (!canHavePersonal(me)) throw new HttpError(403, 'Personal tasks are not available for staff.');
  send(res, 200, personalLists(me));
});
for (const kind of Object.keys(PERSONAL_KINDS)) route('POST', '/api/personal/' + kind, true, async (req, res, body, me) => {
  const k = PERSONAL_KINDS[kind];
  if (!canHavePersonal(me)) throw new HttpError(403, 'Personal tasks are not available for staff.');
  const name = str(body.name, 80, k[1]); if (!name) throw bad(`Enter a ${k[2]} name.`);
  if (db.prepare(`SELECT 1 FROM ${k[0]} WHERE user_id = ? AND name = ?`).get(me.id, name)) throw bad(`You already have that ${k[2]}.`);
  const r = db.prepare(`INSERT INTO ${k[0]} (user_id, name) VALUES (?,?)`).run(me.id, name);
  send(res, 201, { item: { id: Number(r.lastInsertRowid), name } });
});
function checkPersonal(me, table, v, what) {
  const id = intOrNull(v); if (id === null) return null;
  if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND user_id = ?`).get(id, me.id)) throw bad(`Choose one of your ${what}.`);
  return id;
}

/* ---- categories ---- */
route('GET', '/api/categories', true, async (req, res) => send(res, 200, { categories: db.prepare('SELECT id, name FROM categories ORDER BY name').all() }));
route('POST', '/api/categories', true, async (req, res, body, me) => {
  if (!['owner', 'partner'].includes(me.role)) throw new HttpError(403, 'Only the owner and partners can add categories.');
  const name = str(body.name, 50, 'Category'); if (!name) throw bad('Enter a category name.');
  if (db.prepare('SELECT 1 FROM categories WHERE name = ? COLLATE NOCASE').get(name)) throw bad('That category already exists.');
  const r = db.prepare('INSERT INTO categories (name) VALUES (?)').run(name);
  send(res, 201, { category: { id: Number(r.lastInsertRowid), name } });
});
route('DELETE', '/api/categories/:id', true, async (req, res, body, me, params) => {
  if (me.role !== 'owner') throw new HttpError(403, 'Only the owner can change categories.');
  db.prepare('UPDATE tasks SET category_id = NULL WHERE category_id = ?').run(Number(params.id));
  db.prepare('UPDATE recurring SET category_id = NULL WHERE category_id = ?').run(Number(params.id));
  db.prepare('DELETE FROM categories WHERE id = ?').run(Number(params.id));
  send(res, 200, { ok: true });
});

/* ---- clients ---- */
function clientOut(c, me) {
  const staffIds = db.prepare('SELECT user_id FROM client_staff WHERE client_id = ?').all(c.id).map(r => r.user_id);
  const logins = db.prepare('SELECT authority, login_id, secret_enc, pin_enc, updated_at FROM client_logins WHERE client_id = ?').all(c.id)
    .map(l => ({ authority: l.authority, loginId: l.login_id, hasPassword: !!l.secret_enc, hasPin: !!l.pin_enc, updatedAt: l.updated_at }));
  return {
    id: c.id, name: c.name, code: c.code, entityType: c.entity_type, ntn: c.ntn, strn: c.strn, cnic: c.cnic,
    contactPerson: c.contact_person, phone: c.phone, email: c.email, notes: c.notes, managerId: c.manager_id,
    managerName: c.manager_name || '', active: !!c.active, staffIds, logins, canEdit: canEditClient(me, c), canDeleteLogins: canEditClient(me, c) && me.role !== 'staff',
    scope: c.scope === 'intl' ? 'intl' : 'local', country: c.country || '', taxId: c.tax_id || '',
    authorizedCapital: c.authorized_capital || '', paidUpCapital: c.paid_up_capital || '',
    accessIds: c.scope === 'intl' ? db.prepare('SELECT user_id FROM client_access WHERE client_id = ?').all(c.id).map(r => r.user_id) : [],
  };
}
const CLIENT_SELECT = 'SELECT c.*, m.name manager_name FROM clients c LEFT JOIN users m ON m.id = c.manager_id';
function getClient(id) { return db.prepare(CLIENT_SELECT + ' WHERE c.id = ?').get(Number(id)); }

route('GET', '/api/clients', true, async (req, res, body, me) => {
  const ids = visibleClientIds(me);
  const rows = ids === null ? db.prepare(CLIENT_SELECT + ' ORDER BY c.name').all()
    : ids.length ? db.prepare(`${CLIENT_SELECT} WHERE c.id IN (${ids.map(() => '?').join(',')}) ORDER BY c.name`).all(...ids) : [];
  send(res, 200, { clients: rows.map(c => clientOut(c, me)) });
});

function clientFields(body, me, existing) {
  const f = {};
  const map = { name: ['name', 120, 'Client name'], code: ['code', 30, 'Client code'], ntn: ['ntn', 30, 'NTN'], strn: ['strn', 30, 'STRN'], cnic: ['cnic', 20, 'CNIC'],
    contactPerson: ['contact_person', 80, 'Contact person'], phone: ['phone', 40, 'Phone'], email: ['email', 120, 'Email'], notes: ['notes', 2000, 'Notes'],
    country: ['country', 60, 'Country'], taxId: ['tax_id', 40, 'Tax ID'],
    authorizedCapital: ['authorized_capital', 30, 'Authorized capital'], paidUpCapital: ['paid_up_capital', 30, 'Paid-up capital'] };
  for (const [k, [col, max, label]] of Object.entries(map)) if (k in body) f[col] = str(body[k], max, label);
  if ('name' in f && !f.name) throw bad('Enter the client name.');
  if ('entityType' in body) { if (!ENTITY_TYPES.includes(body.entityType)) throw bad('Choose a client type.'); f.entity_type = body.entityType; }
  if ('managerId' in body) {
    if (me.role !== 'owner') { if (Number(body.managerId) !== me.id) throw new HttpError(403, 'Only the owner can put another partner in charge of a client.'); }
    const mid = intOrNull(body.managerId);
    if (mid !== null && !db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'partner' AND active = 1 AND deleted = 0").get(mid)) throw bad('Choose an active partner.');
    f.manager_id = mid;
  }
  if ('active' in body) { if (me.role !== 'owner') throw new HttpError(403, 'Only the owner can archive clients.'); f.active = body.active ? 1 : 0; }
  return f;
}
function setClientAccess(clientId, ids, managerId) {
  if (!Array.isArray(ids)) throw bad('People list is not valid.');
  const set = new Set(ids.map(Number)); if (managerId) set.add(managerId); // the partner in charge always has access
  for (const id of set) {
    const u = db.prepare("SELECT name, role, work_area FROM users WHERE id = ? AND role IN ('partner','staff') AND active = 1 AND deleted = 0").get(id);
    if (!u) throw bad('One of the chosen people is not active.');
    if (u.role === 'staff' && u.work_area === 'local') throw bad(`${u.name} works on local clients only. Change their "Works on" setting on People first.`);
  }
  db.prepare('DELETE FROM client_access WHERE client_id = ?').run(clientId);
  const ins = db.prepare('INSERT INTO client_access (client_id, user_id) VALUES (?,?)'); for (const id of set) ins.run(clientId, id);
}
function setClientStaff(me, clientId, managerId, staffIds) {
  if (!Array.isArray(staffIds)) throw bad('Staff list is not valid.');
  const ids = [...new Set(staffIds.map(Number))];
  for (const id of ids) {
    const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff' AND active = 1").get(id);
    if (!u) throw bad('One of the chosen staff members is not active.');
    if (u.work_area === 'intl') throw bad(`${u.name} works on international clients only.`);
    if (me.role === 'partner' && u.manager_id !== me.id) throw bad('You can only assign your own staff.');
  }
  db.prepare('DELETE FROM client_staff WHERE client_id = ?').run(clientId);
  const ins = db.prepare('INSERT INTO client_staff VALUES (?,?)'); for (const id of ids) ins.run(clientId, id);
}
route('POST', '/api/clients', true, async (req, res, body, me) => {
  const staff = me.role === 'staff';
  if (me.role === 'partner') body.managerId = me.id;
  if (staff) {
    // Staff may add a client: it goes to their own partner, and they are the staff member on it
    delete body.managerId; delete body.active;
    const area = me.work_area || 'local', wantIntl = body.scope === 'intl';
    if (wantIntl && area === 'local') throw new HttpError(403, 'You work on local clients only.');
    if (!wantIntl && area === 'intl') throw new HttpError(403, 'You work on international clients only.');
    body.staffIds = [me.id]; body.accessIds = [me.id];
  }
  if (!('name' in body)) throw bad('Enter the client name.');
  const f = clientFields(body, me, null);
  f.scope = body.scope === 'intl' ? 'intl' : 'local';
  f.created_by = me.id;
  if (staff) {
    const boss = me.manager_id && db.prepare("SELECT id FROM users WHERE id = ? AND role = 'partner' AND active = 1 AND deleted = 0").get(me.manager_id);
    f.manager_id = boss ? boss.id : null;
  }
  const id = tx(() => {
    const now = Date.now(); const cols = Object.keys(f);
    const r = db.prepare(`INSERT INTO clients (${cols.join(',')}, created_at, updated_at) VALUES (${cols.map(() => '?').join(',')}, ?, ?)`).run(...cols.map(k => f[k]), now, now);
    const cid = Number(r.lastInsertRowid);
    if (f.scope === 'intl') setClientAccess(cid, body.accessIds || [], f.manager_id);
    else if (body.staffIds) setClientStaff(me, cid, f.manager_id, body.staffIds);
    return cid;
  });
  send(res, 201, { client: clientOut(getClient(id), me) });
});
route('PATCH', '/api/clients/:id', true, async (req, res, body, me, params) => {
  const c = getClient(params.id);
  if (!canSeeClient(me, c)) throw new HttpError(404, 'Client not found.');
  if (!canEditClient(me, c)) throw new HttpError(403, 'You can view this client but not change it.');
  if (me.role === 'staff') { delete body.staffIds; delete body.accessIds; delete body.managerId; delete body.active; } // staff edit details only
  const f = clientFields(body, me, c);
  tx(() => {
    const cols = Object.keys(f);
    if (cols.length) db.prepare(`UPDATE clients SET ${cols.map(k => k + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`).run(...cols.map(k => f[k]), Date.now(), c.id);
    if (c.scope === 'intl') {
      if ('accessIds' in body || 'managerId' in f) {
        const cur = db.prepare('SELECT user_id FROM client_access WHERE client_id = ?').all(c.id).map(r => r.user_id);
        const mid = 'manager_id' in f ? f.manager_id : c.manager_id;
        const next = new Set([...(body.accessIds ?? cur).map(Number), ...(mid ? [mid] : [])]);
        // Nobody may lose access while they still have open work for this client
        for (const uid of cur.filter(id => !next.has(id))) {
          const open = db.prepare("SELECT COUNT(*) n FROM task_assignees ta JOIN tasks t ON t.id = ta.task_id WHERE t.client_id = ? AND ta.user_id = ? AND t.status <> 'done'").get(c.id, uid).n
                     + db.prepare('SELECT COUNT(*) n FROM recurring WHERE client_id = ? AND assignee_id = ? AND active = 1').get(c.id, uid).n;
          if (open) throw bad(`${db.prepare('SELECT name FROM users WHERE id = ?').get(uid).name} still has ${open} open or recurring task${open === 1 ? '' : 's'} for this client. Reassign them first.`);
        }
        setClientAccess(c.id, [...next], mid);
      }
    } else if ('staffIds' in body) {
      // a partner editing keeps staff from other teams that the owner assigned
      let keep = [];
      if (me.role === 'partner') keep = db.prepare('SELECT cs.user_id FROM client_staff cs JOIN users u ON u.id = cs.user_id WHERE cs.client_id = ? AND u.manager_id <> ?').all(c.id, me.id).map(r => r.user_id);
      setClientStaff(me, c.id, f.manager_id ?? c.manager_id, body.staffIds);
      const ins = db.prepare('INSERT OR IGNORE INTO client_staff VALUES (?,?)'); for (const k of keep) ins.run(c.id, k);
    }
  });
  send(res, 200, { client: clientOut(getClient(c.id), me) });
});
// Local clients use the fixed Pakistani portals; international clients can name their own (HMRC, IRS, ...)
function portalName(c, raw) {
  let a; try { a = decodeURIComponent(String(raw)).trim(); } catch { throw bad('Unknown portal.'); }
  if (c.scope !== 'intl') { a = a.toUpperCase(); if (!AUTHORITIES.includes(a)) throw bad('Unknown portal.'); return a; }
  if (!/^[A-Za-z0-9 .&()'-]{1,40}$/.test(a)) throw bad('Portal name can use letters, numbers, spaces and . & ( ) - (up to 40 characters).');
  return a;
}
route('PUT', '/api/clients/:id/logins/:auth', true, async (req, res, body, me, params) => {
  const c = getClient(params.id);
  if (!canSeeClient(me, c)) throw new HttpError(404, 'Client not found.');
  if (!canEditClient(me, c)) throw new HttpError(403, 'You can view this client\'s logins but not change them.');
  const auth = portalName(c, params.auth);
  const loginId = str(body.loginId, 80, 'Login ID');
  const cur = db.prepare('SELECT * FROM client_logins WHERE client_id = ? AND authority = ?').get(c.id, auth);
  if (me.role === 'staff' && cur && ((body.password === '' && cur.secret_enc) || (body.pin === '' && cur.pin_enc)))
    throw new HttpError(403, 'Staff can replace a saved password or PIN but not clear it. Ask your partner.');
  // null/undefined keeps the saved value; '' clears it
  const secret = body.password == null ? (cur?.secret_enc || '') : encrypt(str(body.password, 200, 'Password'));
  const pin = body.pin == null ? (cur?.pin_enc || '') : encrypt(str(body.pin, 50, 'PIN'));
  db.prepare(`INSERT INTO client_logins (client_id, authority, login_id, secret_enc, pin_enc, updated_at, updated_by) VALUES (?,?,?,?,?,?,?)
              ON CONFLICT(client_id, authority) DO UPDATE SET login_id=excluded.login_id, secret_enc=excluded.secret_enc, pin_enc=excluded.pin_enc, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
    .run(c.id, auth, loginId, secret, pin, Date.now(), me.id);
  send(res, 200, { client: clientOut(getClient(c.id), me) });
});
route('DELETE', '/api/clients/:id/logins/:auth', true, async (req, res, body, me, params) => {
  const c = getClient(params.id);
  if (!canSeeClient(me, c)) throw new HttpError(404, 'Client not found.');
  if (!canEditClient(me, c)) throw new HttpError(403, 'You can view this client\'s logins but not change them.');
  if (me.role === 'staff') throw new HttpError(403, 'Staff can add and update logins but not delete them. Ask your partner.');
  db.prepare('DELETE FROM client_logins WHERE client_id = ? AND authority = ?').run(c.id, portalName(c, params.auth));
  send(res, 200, { client: clientOut(getClient(c.id), me) });
});
route('POST', '/api/clients/:id/logins/:auth/reveal', true, async (req, res, body, me, params) => {
  const c = getClient(params.id);
  if (!canSeeClient(me, c)) throw new HttpError(404, 'Client not found.');
  const auth = portalName(c, params.auth);
  const l = db.prepare('SELECT * FROM client_logins WHERE client_id = ? AND authority = ?').get(c.id, auth);
  if (!l) throw new HttpError(404, 'No login saved for this portal.');
  const out = { loginId: l.login_id, password: decrypt(l.secret_enc), pin: decrypt(l.pin_enc) };
  db.prepare('INSERT INTO secret_views (client_id, authority, user_id, viewed_at) VALUES (?,?,?,?)').run(c.id, auth, me.id, Date.now());
  send(res, 200, out);
});
route('GET', '/api/clients/:id/access-log', true, async (req, res, body, me, params) => {
  const c = getClient(params.id);
  if (!canSeeClient(me, c) || !canEditClient(me, c)) throw new HttpError(404, 'Client not found.');
  const rows = db.prepare(`SELECT v.authority, v.viewed_at, u.name FROM secret_views v JOIN users u ON u.id = v.user_id
                           WHERE v.client_id = ? ORDER BY v.viewed_at DESC LIMIT 100`).all(c.id);
  send(res, 200, { log: rows.map(r => ({ authority: r.authority, at: r.viewed_at, name: r.name })) });
});

/* ---- import clients and their portal logins from a spreadsheet (owner) ----
 * Same two steps as the recurring import: commit=false previews, commit=true saves.
 * Passwords and PINs are never sent back to the page; they are encrypted as they are saved. */
route('POST', '/api/clients/import', true, async (req, res, body, me) => {
  if (me.role !== 'owner') throw new HttpError(403, 'Only the owner can import clients.');
  if (!Array.isArray(body.rows) || !body.rows.length) throw bad('The file has no rows to import.');
  if (body.rows.length > 3000) throw bad('Import up to 3,000 rows at a time.');
  const existing = new Map(db.prepare("SELECT * FROM clients WHERE scope <> 'intl'").all().map(c => [norm(c.name), c]));
  const partnersByName = new Map(db.prepare("SELECT id, name FROM users WHERE role = 'partner' AND active = 1 AND deleted = 0").all().map(u => [norm(u.name), u]));
  const seen = new Map(); const plan = [];
  const results = body.rows.map((row, i) => {
    const errors = [], notes = []; const line = Number(row.line) || i + 1;
    const name = String(row.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!name) errors.push('Client name is empty');
    const typeRaw = norm(row.entityType); const entityType = ENTITY_TYPES.find(t => t.toLowerCase() === typeRaw) || (typeRaw ? null : 'Company');
    if (!entityType) errors.push(`Client type must be ${ENTITY_TYPES.join(', ')}`);
    const fields = {};
    for (const [k, col, max] of [['cnic', 'cnic', 20], ['ntn', 'ntn', 30], ['strn', 'strn', 30], ['email', 'email', 120], ['phone', 'phone', 40], ['contactPerson', 'contact_person', 80]]) {
      const val = String(row[k] ?? '').trim(); if (val) fields[col] = val.slice(0, max);
    }
    for (const [k, col] of [['authorizedCapital', 'authorized_capital'], ['paidUpCapital', 'paid_up_capital']]) { const val = cleanMoney(row[k]); if (val) fields[col] = val; }
    let managerId;
    if (String(row.partner ?? '').trim()) { const p = partnersByName.get(norm(row.partner)); if (!p) errors.push(`No partner called "${row.partner}"`); else managerId = p.id; }
    const logins = [];
    for (const a of AUTHORITIES) {
      const l = row.logins?.[a]; if (!l) continue;
      const id = String(l.id ?? '').trim().slice(0, 80), pw = String(l.password ?? ''), pin = String(l.pin ?? '').trim();
      if (!id && !pw && !pin) continue;
      if ((pw || pin) && !CRED_KEY) { errors.push('Saving portal passwords is switched off: CRED_KEY is not set on the server'); break; }
      if (pw.length > 200 || pin.length > 50) { errors.push(`${a} password or PIN is too long`); continue; }
      logins.push({ a, id, pw, pin });
    }
    const key = norm(name); const client = existing.get(key);
    let status = errors.length ? 'error' : 'ok';
    if (status === 'ok' && seen.has(key)) { status = 'skip'; notes.push(`Same client as row ${seen.get(key)}; only the first is imported`); }
    if (name && !seen.has(key)) seen.set(key, line);
    if (status === 'ok') {
      if (client) {
        notes.push('Existing client: blank details will be filled in');
        for (const l of logins) if (db.prepare('SELECT 1 FROM client_logins WHERE client_id = ? AND authority = ?').get(client.id, l.a)) notes.push(`Saved ${l.a} login will be replaced`);
      } else notes.push('New client');
      if (logins.length) notes.push('Logins: ' + logins.map(l => l.a + (l.pw ? ' (with password' + (l.pin ? ' and PIN)' : ')') : '')).join(', '));
      plan.push({ key, name, entityType, fields, managerId, logins, client });
    }
    return { line, name, status, errors, notes };
  });
  const summary = { ok: plan.length, skip: results.filter(r => r.status === 'skip').length, error: results.filter(r => r.status === 'error').length,
    newClients: plan.filter(p => !p.client).length, logins: plan.reduce((n, p) => n + p.logins.length, 0) };
  if (!body.commit) return send(res, 200, { results, summary });
  if (!plan.length) throw bad('There is nothing to import. Fix the rows marked with a problem and try again.');
  tx(() => {
    const now = Date.now();
    for (const p of plan) {
      let id = p.client?.id;
      if (!id) {
        const cols = { name: p.name, entity_type: p.entityType, scope: 'local', ...p.fields, ...(p.managerId ? { manager_id: p.managerId } : {}) };
        const k = Object.keys(cols);
        id = Number(db.prepare(`INSERT INTO clients (${k.join(',')}, created_at, updated_at) VALUES (${k.map(() => '?').join(',')}, ?, ?)`).run(...k.map(x => cols[x]), now, now).lastInsertRowid);
      } else {
        for (const [col, val] of Object.entries(p.fields)) db.prepare(`UPDATE clients SET ${col} = ? WHERE id = ? AND ${col} = ''`).run(val, id);
        if (p.managerId) db.prepare('UPDATE clients SET manager_id = ? WHERE id = ? AND manager_id IS NULL').run(p.managerId, id);
        db.prepare('UPDATE clients SET updated_at = ? WHERE id = ?').run(now, id);
      }
      for (const l of p.logins)
        db.prepare(`INSERT INTO client_logins (client_id, authority, login_id, secret_enc, pin_enc, updated_at, updated_by) VALUES (?,?,?,?,?,?,?)
                    ON CONFLICT(client_id, authority) DO UPDATE SET
                      login_id = CASE WHEN excluded.login_id = '' THEN client_logins.login_id ELSE excluded.login_id END,
                      secret_enc = CASE WHEN excluded.secret_enc = '' THEN client_logins.secret_enc ELSE excluded.secret_enc END,
                      pin_enc = CASE WHEN excluded.pin_enc = '' THEN client_logins.pin_enc ELSE excluded.pin_enc END,
                      updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
          .run(id, l.a, l.id, encrypt(l.pw), encrypt(l.pin), now, me.id); // blank cells never wipe a saved login
    }
  });
  send(res, 200, { results, summary, imported: plan.length });
});

/* ---- tasks ---- */
route('GET', '/api/tasks', true, async (req, res, body, me) => {
  const pm = partnerMap(); const am = assigneeMap(); const ctx = intlCtx(me);
  const rows = db.prepare(TASK_SELECT + ' ORDER BY t.created_at DESC').all()
    .map(t => { t._as = am.get(t.id); return t; }).filter(t => visibleTask(me, t, pm.get(t.id) || [], ctx));
  send(res, 200, { tasks: rows.map(t => taskOut(t, me, pm.get(t.id) || [])) });
});
// Owner: anyone. Partner: any partner or staff member.
function checkAssignee(me, id) {
  const a = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1 AND deleted = 0').get(Number(id));
  if (!a) throw bad('Choose who this task is for.');
  if (me.role === 'owner') return a;
  if (me.role === 'staff') { if (a.id === me.id) return a; throw bad('You can only add tasks for yourself.'); }
  if (me.role === 'partner') { if (a.role === 'owner') throw bad('Partners can assign to partners and staff.'); return a; }
  if (me.role === 'manager' && teamIds(me).includes(a.id)) return a;
  throw bad('You can only assign tasks to your own team.');
}
const canHavePersonal = me => ['owner', 'partner', 'manager'].includes(me.role);
// Client and category are compulsory on work assigned to someone else, and on anything staff add
const needsClientCat = (me, assigneeIds, creatorId, visibility) => visibility === 'business' && (assigneeIds.some(id => id !== creatorId) || me.role === 'staff');
function readAssignees(body) {
  const raw = Array.isArray(body.assigneeIds) ? body.assigneeIds : [body.assigneeId];
  const ids = [...new Set(raw.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length) throw bad('Choose who this task is for.');
  if (ids.length > 25) throw bad('Choose up to 25 people for one task.');
  return ids;
}
function requireClientCat(cat, cli) {
  if (cat == null) throw bad('Choose a task category.');
  if (cli == null) throw bad('Choose a client.');
}
const NEED_PARTNER = 'Business tasks you add for yourself need at least one partner who can follow them.';
function checkCategory(v) { const id = intOrNull(v); if (id === null) return null; if (!db.prepare('SELECT 1 FROM categories WHERE id = ?').get(id)) throw bad('Choose a valid category.'); return id; }
function checkClient(me, v) { const id = intOrNull(v); if (id === null) return null; const c = getClient(id); if (!canSeeClient(me, c) || !c.active) throw bad('Choose one of your clients.'); return id; }

route('POST', '/api/tasks', true, async (req, res, body, me) => {
  // Staff may add business tasks for themselves only; the owner and their partner see them.
  const title = str(body.title, 160, 'Task'); if (!title) throw bad('Enter a task title.');
  const notes = str(body.notes, 2000, 'Notes'); const due = str(body.due, 10, 'Due date');
  const priority = ['high', 'medium', 'low'].includes(body.priority) ? body.priority : 'medium';
  if (!isDate(due)) throw bad('Due date is not valid.');
  const visibility = body.visibility === 'personal' ? 'personal' : 'business';
  let people, partners;
  if (visibility === 'personal') {
    if (!canHavePersonal(me)) throw new HttpError(403, 'Personal tasks are not available for staff.');
    people = [me.id]; partners = []; // a personal task is always your own and nobody else sees it
  } else {
    people = readAssignees(body).map(id => checkAssignee(me, id).id);
    partners = checkPartners(body.partnerIds, null);
  }
  const per = visibility === 'personal';
  const cat = per ? null : checkCategory(body.categoryId); const cli = per ? null : checkClient(me, body.clientId);
  const pcat = per ? checkPersonal(me, 'personal_categories', body.personalCategoryId, 'personal categories') : null;
  const proj = per ? checkPersonal(me, 'personal_projects', body.projectId, 'projects') : null;
  if (needsClientCat(me, people, me.id, visibility)) requireClientCat(cat, cli);
  checkIntlPeople(cli, [...people, ...partners]);
  checkWorkArea(cli, people);
  const now = Date.now();
  const id = tx(() => {
    const r = db.prepare(`INSERT INTO tasks (title,notes,priority,due,assignee_id,created_by,created_at,updated_at,updated_by,category_id,client_id,visibility,pcat_id,project_id)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(title, notes, priority, due, people[0], me.id, now, now, me.id, cat, cli, visibility, pcat, proj);
    const tid = Number(r.lastInsertRowid);
    setTaskAssignees(tid, people); setTaskPartners(tid, partners);
    return tid;
  });
  send(res, 201, { task: taskOut(db.prepare(TASK_SELECT + ' WHERE t.id = ?').get(id), me) });
});
route('PATCH', '/api/tasks/:id', true, async (req, res, body, me, params) => {
  const t = db.prepare(TASK_SELECT + ' WHERE t.id = ?').get(Number(params.id));
  if (!visibleTask(me, t)) throw new HttpError(404, 'Task not found.');
  const full = canEditTask(me, t); const sets = {}; let statusLog = null;
  const curPeople = aIds(t); const mine = curPeople.includes(me.id);
  if ('status' in body) {
    if (!['todo', 'doing', 'done'].includes(body.status)) throw bad('Unknown status.');
    if (!full && !mine) throw new HttpError(403, 'You can only update your own tasks.');
    if (t.status === 'done' && body.status !== 'done') {
      if (!canReopen(me, t)) throw new HttpError(403, `This task is done, so its status is locked. Only ${t.creator_name && t.created_by !== me.id ? t.creator_name + ' (who assigned it)' : 'the partner who assigned it'} or the owner can change it.`);
      const reason = str(body.reason, 500, 'Reason');
      if (!reason) throw bad('Give a reason for changing the status of a done task.');
      statusLog = { from: 'done', to: body.status, reason };
    } else if (t.status !== body.status) statusLog = { from: t.status, to: body.status, reason: '' };
    if (t.status !== body.status) { sets.status = body.status; sets.done_at = body.status === 'done' ? Date.now() : null; }
    if (body.status === 'done' && t.on_hold) sets.on_hold = 0; // finishing the task ends any hold
  }
  if ('progress' in body) {
    if (!full && !mine) throw new HttpError(403, 'You can only update your own tasks.');
    sets.progress = str(body.progress, 1000, 'Progress note');
  }
  if (body.triage && t.client_request_by) { // the client's request has been looked at and assigned
    if (!full) throw new HttpError(403, 'Only the partner in charge or the owner can assign a client request.');
    sets.request_triaged = 1;
  }
  if ('clientNote' in body) { // shown to the client on their portal
    if (!full && !mine) throw new HttpError(403, 'You can only update your own tasks.');
    if (t.visibility === 'personal' || !t.client_id) throw bad('Only tasks for a client can have an update for the client.');
    const v = str(body.clientNote, 1000, 'Update for the client');
    if (v !== t.client_note) { sets.client_note = v; sets.client_note_at = v ? Date.now() : null; }
  }
  for (const f of ['title', 'notes', 'priority', 'due', 'categoryId', 'clientId']) {
    if (!(f in body)) continue;
    if (!full) throw new HttpError(403, 'You can update status and progress only.');
    if (f === 'title') { const v = str(body.title, 160, 'Task'); if (!v) throw bad('Enter a task title.'); sets.title = v; }
    if (f === 'notes') sets.notes = str(body.notes, 2000, 'Notes');
    if (f === 'priority') { if (!['high', 'medium', 'low'].includes(body.priority)) throw bad('Unknown priority.'); sets.priority = body.priority; }
    if (f === 'due') { const v = str(body.due, 10, 'Due date'); if (!isDate(v)) throw bad('Due date is not valid.'); sets.due = v; }
    if (f === 'categoryId') sets.category_id = checkCategory(body.categoryId);
    if (f === 'clientId') sets.client_id = (intOrNull(body.clientId) === t.client_id) ? t.client_id : checkClient(me, body.clientId);
  }
  const changingPeople = 'assigneeIds' in body || 'assigneeId' in body;
  let people = curPeople;
  if (changingPeople) {
    if (!full) throw new HttpError(403, 'You can update status and progress only.');
    // people already on the task may stay; anyone new must be someone you are allowed to assign
    people = readAssignees(body).map(id => curPeople.includes(id) ? id : checkAssignee(me, id).id);
    const lead = people.includes(t.assignee_id) ? t.assignee_id : people[0]; // keep the lead assignee if they are still on it
    if (lead !== t.assignee_id) sets.assignee_id = lead;
  }
  if ('visibility' in body) {
    if (!['business', 'personal'].includes(body.visibility)) throw bad('Choose Business or Personal.');
    if (body.visibility !== t.visibility && t.created_by !== me.id) throw new HttpError(403, 'Only the person who added this task can change Business or Personal.');
    if (body.visibility === 'personal' && !canHavePersonal(me)) throw new HttpError(403, 'Personal tasks are not available for staff.');
    sets.visibility = body.visibility;
  }
  if ('partnerIds' in body && !full) throw new HttpError(403, 'You can update status and progress only.');
  const vis = sets.visibility ?? t.visibility;
  if (vis === 'personal') {
    // personal tasks use the creator's own categories and projects, never business ones or a client
    sets.category_id = null; sets.client_id = null;
    if ('personalCategoryId' in body) sets.pcat_id = checkPersonal(me, 'personal_categories', body.personalCategoryId, 'personal categories');
    if ('projectId' in body) sets.project_id = checkPersonal(me, 'personal_projects', body.projectId, 'projects');
  } else if (t.pcat_id !== null || t.project_id !== null) { sets.pcat_id = null; sets.project_id = null; }
  if (('categoryId' in body || 'clientId' in body || changingPeople) && needsClientCat(me, people, t.created_by, vis))
    requireClientCat('category_id' in sets ? sets.category_id : t.category_id, 'client_id' in sets ? sets.client_id : t.client_id);
  let partners = 'partnerIds' in body ? checkPartners(body.partnerIds, null) : taskPartners(t.id).map(p => p.id);
  if (vis === 'personal') {
    if (people.length !== 1 || people[0] !== t.created_by) throw bad('A personal task can only be for the person who added it.');
    partners = [];
  }
  const client = 'client_id' in sets ? sets.client_id : t.client_id;
  if ('clientId' in body || changingPeople || 'partnerIds' in body) checkIntlPeople(client, [...people, ...(vis === 'personal' ? [] : partners)]);
  if ('clientId' in body || changingPeople) checkWorkArea(client, people);
  // a partner who hands his part on stays involved so he can follow it
  if (me.role === 'partner' && mine && !people.includes(me.id) && vis === 'business' && !partners.includes(me.id)) partners.push(me.id);
  const keys = Object.keys(sets);
  tx(() => {
    if (keys.length) {
      sets.updated_at = Date.now(); sets.updated_by = me.id; keys.push('updated_at', 'updated_by');
      db.prepare(`UPDATE tasks SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map(k => sets[k]), t.id);
    }
    if (changingPeople) setTaskAssignees(t.id, people);
    if ('partnerIds' in body || vis === 'personal' || changingPeople) setTaskPartners(t.id, partners);
    if (statusLog) db.prepare('INSERT INTO task_status_log (task_id, user_id, at, from_status, to_status, reason) VALUES (?,?,?,?,?,?)').run(t.id, me.id, Date.now(), statusLog.from, statusLog.to, statusLog.reason);
  });
  send(res, 200, { task: taskOut(db.prepare(TASK_SELECT + ' WHERE t.id = ?').get(t.id), me) });
});
route('DELETE', '/api/tasks/:id', true, async (req, res, body, me, params) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(params.id));
  if (!visibleTask(me, t)) throw new HttpError(404, 'Task not found.');
  if (!canDeleteTask(me, t)) throw new HttpError(403, 'You cannot delete this task. Ask the person who assigned it or the owner.');
  db.prepare('DELETE FROM tasks WHERE id = ?').run(t.id);
  send(res, 200, { ok: true });
});

/* ---- recurring tasks ---- */
// Every due date for a rule from `fromYmd` (exclusive) to `toYmd` (inclusive)
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const isoDow = ymd => { const d = new Date(ymd + 'T00:00:00Z').getUTCDay(); return d === 0 ? 7 : d; }; // 1 = Monday … 7 = Sunday
function dueDates(r, fromYmd, toYmd) {
  if (r.frequency === 'weekly') { // due_day holds the weekday, 1 = Monday … 7 = Sunday
    const out = []; let d = addDays(fromYmd, 1);
    d = addDays(d, (r.due_day - isoDow(d) + 7) % 7);
    for (; d <= toYmd; d = addDays(d, 7)) out.push({ due: d, period: 'D' + d, label: `${Number(d.slice(8))} ${MON[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}` });
    return out;
  }
  const out = []; const months = r.months ? r.months.split(',').map(Number) : [];
  let y = Number(fromYmd.slice(0, 4)), m = Number(fromYmd.slice(5, 7));
  const endY = Number(toYmd.slice(0, 4)), endM = Number(toYmd.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    const hit = r.frequency === 'monthly' || (r.frequency === 'quarterly' && months.includes(m)) || (r.frequency === 'annual' && m === r.due_month);
    if (hit) {
      const due = `${y}-${pad(m)}-${pad(Math.min(r.due_day, dim(y, m)))}`;
      if (due > fromYmd && due <= toYmd) out.push({ due, ...periodLabel(r, y, m) });
    }
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}
// The period a return covers: the month or quarter before the due date; tax year for annual
function periodLabel(r, y, m) {
  if (r.frequency === 'monthly') { let py = y, pm = m - 1; if (pm < 1) { pm = 12; py--; } return { period: `${py}-${pad(pm)}`, label: `${MON[pm - 1]} ${py}` }; }
  if (r.frequency === 'quarterly') {
    let ey = y, em = m - 1; if (em < 1) { em = 12; ey--; }
    let sy = ey, sm = em - 2; if (sm < 1) { sm += 12; sy--; }
    return { period: `${ey}-Q${pad(em)}`, label: `${MON[sm - 1]}–${MON[em - 1]} ${ey}` };
  }
  if (r._cat && !/income tax/i.test(r._cat)) return { period: `Y${y}`, label: String(y) }; // e.g. Annual AGM — Client — 2026
  const ty = m >= 7 ? y : y - 1;
  return { period: `TY${ty}`, label: `Tax Year ${ty}` };
}
function generateRecurring(onlyId) {
  const today = localToday(); let made = 0;
  const rules = onlyId ? db.prepare('SELECT * FROM recurring WHERE id = ? AND active = 1').all(onlyId) : db.prepare('SELECT * FROM recurring WHERE active = 1').all();
  for (const r of rules) {
    const people = ruleAssignees(r).filter(id => db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1 AND deleted = 0').get(id));
    if (!people.length) continue;
    r._cat = r.category_id ? (db.prepare('SELECT name FROM categories WHERE id = ?').get(r.category_id)?.name || '') : '';
    const client = r.client_id ? db.prepare('SELECT * FROM clients WHERE id = ?').get(r.client_id) : null;
    if (client && !client.active) continue;
    const from = r.last_due || addDays(today, -1);
    const list = dueDates(r, from, addDays(today, r.lead_days));
    if (!list.length) continue;
    tx(() => {
      for (const d of list) {
        const title = [r.title, client?.name, d.label].filter(Boolean).join(' — ');
        const now = Date.now();
        const ins = db.prepare(`INSERT INTO tasks (title,notes,priority,due,assignee_id,created_by,created_at,updated_at,updated_by,category_id,client_id,recurring_id,period)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(title, r.notes, r.priority, d.due, people[0], r.created_by, now, now, r.created_by, r.category_id, r.client_id, r.id, d.period);
        const pids = (r.partner_ids || '').split(',').filter(Boolean).map(Number)
          .filter(id => db.prepare("SELECT 1 FROM users WHERE id = ? AND role IN ('partner','owner') AND active = 1 AND deleted = 0").get(id));
        setTaskPartners(Number(ins.lastInsertRowid), pids);
        setTaskAssignees(Number(ins.lastInsertRowid), people);
        made++;
      }
      db.prepare('UPDATE recurring SET last_due = ? WHERE id = ?').run(list[list.length - 1].due, r.id);
    });
  }
  return made;
}
const ruleAssignees = r => { const ids = (r.assignee_ids || '').split(',').filter(Boolean).map(Number); return ids.length ? ids : [r.assignee_id]; };
function nextDue(r) { const t = localToday(); const n = dueDates(r, r.last_due && r.last_due > t ? r.last_due : addDays(t, -1), addDays(t, 400)); return n[0]?.due || ''; }
function ruleOut(r, me) {
  return {
    id: r.id, title: r.title, categoryId: r.category_id, categoryName: r.category_name || '', clientId: r.client_id, clientName: r.client_name || '',
    assigneeId: r.assignee_id, assigneeIds: ruleAssignees(r),
    assigneeName: ruleAssignees(r).map(id => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name).filter(Boolean).join(', '), frequency: r.frequency, dueDay: r.due_day, dueMonth: r.due_month,
    months: r.months ? r.months.split(',').map(Number) : [], leadDays: r.lead_days, priority: r.priority, notes: r.notes, active: !!r.active,
    lastDue: r.last_due, nextDue: r.active ? nextDue(r) : '', createdBy: r.created_by, canEdit: canEditRule(me, r),
    partnerIds: (r.partner_ids || '').split(',').filter(Boolean).map(Number),
  };
}
const RULE_SELECT = `SELECT r.*, k.name category_name, c.name client_name, a.name assignee_name FROM recurring r
  LEFT JOIN categories k ON k.id = r.category_id LEFT JOIN clients c ON c.id = r.client_id JOIN users a ON a.id = r.assignee_id`;
function canSeeRule(me, r) {
  if (intlHidden(me, r.client_id)) return false;
  if (me.role === 'owner') return true;
  const ids = ruleAssignees(r);
  if (r.created_by === me.id || ids.includes(me.id)) return true;
  if (me.role === 'partner') { const team = teamIds(me); return ids.some(id => team.includes(id)) || (r.partner_ids || '').split(',').map(Number).includes(me.id); }
  return false;
}
function canEditRule(me, r) {
  if (me.role === 'owner' || (me.role !== 'staff' && r.created_by === me.id)) return true;
  if (me.role !== 'partner' || ruleAssignees(r).includes(me.id)) return false;
  const team = teamIds(me); return ruleAssignees(r).some(id => team.includes(id));
}
function ruleFields(body, me, cur) {
  const f = {};
  if ('title' in body) { f.title = str(body.title, 120, 'Task name'); if (!f.title) throw bad('Enter the task name.'); }
  if ('categoryId' in body) f.category_id = checkCategory(body.categoryId);
  if ('clientId' in body) f.client_id = (cur && intOrNull(body.clientId) === cur.client_id) ? cur.client_id : checkClient(me, body.clientId);
  if ('assigneeIds' in body || 'assigneeId' in body) {
    const cur0 = cur ? ruleAssignees(cur) : [];
    const ids = readAssignees(body).map(id => cur0.includes(id) ? id : checkAssignee(me, id).id);
    f.assignee_id = ids[0]; f.assignee_ids = ids.join(',');
  }
  if ('frequency' in body) { if (!['weekly', 'monthly', 'quarterly', 'annual'].includes(body.frequency)) throw bad('Choose how often it repeats.'); f.frequency = body.frequency; }
  if ('dueDay' in body) { const d = Number(body.dueDay); if (!Number.isInteger(d) || d < 1 || d > 31) throw bad('Due day must be between 1 and 31.'); f.due_day = d; }
  if ((f.frequency ?? cur?.frequency) === 'weekly' && !((f.due_day ?? cur?.due_day) >= 1 && (f.due_day ?? cur?.due_day) <= 7)) throw bad('Choose the day of the week it is due.');
  if ('dueMonth' in body) { const d = intOrNull(body.dueMonth); if (d !== null && (!Number.isInteger(d) || d < 1 || d > 12)) throw bad('Choose the due month.'); f.due_month = d; }
  if ('months' in body) {
    if (!Array.isArray(body.months)) throw bad('Choose the months.');
    const ms = [...new Set(body.months.map(Number))].filter(x => x >= 1 && x <= 12).sort((a, b) => a - b); f.months = ms.join(',');
  }
  if ('leadDays' in body) { const d = Number(body.leadDays); if (!Number.isInteger(d) || d < 0 || d > 60) throw bad('Create-ahead days must be between 0 and 60.'); f.lead_days = d; }
  if ('priority' in body) { if (!['high', 'medium', 'low'].includes(body.priority)) throw bad('Unknown priority.'); f.priority = body.priority; }
  if ('notes' in body) f.notes = str(body.notes, 2000, 'Instructions');
  if ('active' in body) f.active = body.active ? 1 : 0;
  if ('partnerIds' in body) f.partner_ids = checkPartners(body.partnerIds, null).join(',');
  const people = 'assignee_ids' in f ? f.assignee_ids.split(',').map(Number) : cur ? ruleAssignees(cur) : [];
  const changed = 'clientId' in body || 'assigneeId' in body || 'assigneeIds' in body;
  if (changed || 'partnerIds' in body)
    checkIntlPeople('client_id' in f ? f.client_id : cur?.client_id,
      [...people, ...(('partner_ids' in f ? f.partner_ids : cur?.partner_ids || '').split(',').filter(Boolean).map(Number))]);
  if (changed) checkWorkArea('client_id' in f ? f.client_id : cur?.client_id, people);
  const freq = f.frequency ?? cur?.frequency;
  if (freq === 'annual' && !(f.due_month ?? cur?.due_month)) throw bad('Choose the month the yearly task is due.');
  if (freq === 'quarterly' && !(f.months ?? cur?.months)) throw bad('Choose the months the quarterly task is due.');
  return f;
}
route('GET', '/api/recurring', true, async (req, res, body, me) => {
  if (me.role === 'staff') return send(res, 200, { rules: [] });
  const rows = db.prepare(RULE_SELECT + ' ORDER BY r.title').all().filter(r => canSeeRule(me, r));
  send(res, 200, { rules: rows.map(r => ruleOut(r, me)) });
});
route('POST', '/api/recurring', true, async (req, res, body, me) => {
  if (me.role === 'staff') throw new HttpError(403, 'Staff cannot set up recurring tasks.');
  if (!('title' in body) || !('frequency' in body) || !('dueDay' in body) || !('assigneeId' in body || 'assigneeIds' in body)) throw bad('Fill in the task name, person, frequency and due day.');
  const f = ruleFields(body, me, null);
  const cols = Object.keys(f);
  const r = db.prepare(`INSERT INTO recurring (${cols.join(',')}, created_by, created_at) VALUES (${cols.map(() => '?').join(',')}, ?, ?)`).run(...cols.map(k => f[k]), me.id, Date.now());
  const id = Number(r.lastInsertRowid);
  const made = generateRecurring(id);
  send(res, 201, { rule: ruleOut(db.prepare(RULE_SELECT + ' WHERE r.id = ?').get(id), me), created: made });
});
/* ---- import recurring tasks from a spreadsheet (owner) ----
 * The page reads the file and sends rows of text. With commit=false nothing is saved: each row comes back
 * marked ok / skip / error with notes, so the owner sees exactly what will happen before importing. */
const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function monthOf(v) {
  const s = norm(v); if (!s) return null;
  if (/^\d+$/.test(s)) { const n = Number(s); return n >= 1 && n <= 12 ? n : null; }
  const i = MONTH_NAMES.findIndex(m => m.startsWith(s.slice(0, 3))); return i >= 0 ? i + 1 : null;
}
const splitNames = v => String(v ?? '').split(/[,;\/&]|\band\b/i).map(s => s.trim()).filter(Boolean);
const cleanMoney = v => { const s = String(v ?? '').replace(/[, ]/g, '').trim(); return /^\d+(\.\d+)?$/.test(s) ? s : String(v ?? '').trim().slice(0, 30); };
route('POST', '/api/recurring/import', true, async (req, res, body, me) => {
  if (me.role !== 'owner') throw new HttpError(403, 'Only the owner can import recurring tasks.');
  if (!Array.isArray(body.rows) || !body.rows.length) throw bad('The file has no rows to import.');
  if (body.rows.length > 2000) throw bad('Import up to 2,000 rows at a time.');
  const users = db.prepare('SELECT * FROM users WHERE deleted = 0 AND active = 1').all();
  const findUser = n => users.filter(u => norm(u.name) === norm(n) || norm(u.username) === norm(n));
  const cats = new Map(db.prepare('SELECT id, name FROM categories').all().map(c => [norm(c.name), c]));
  const clients = new Map(db.prepare('SELECT * FROM clients').all().map(c => [norm(c.name), c]));
  const existing = new Set(db.prepare('SELECT title, client_id FROM recurring').all().map(x => norm(x.title) + '|' + x.client_id));
  const seen = new Set(); const newClients = new Map(); const newCats = new Map(); const plan = [];
  const results = body.rows.map((row, i) => {
    const errors = [], notes = []; const line = Number(row.line) || i + 1;
    let title = String(row.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const freqRaw = norm(row.repeat);
    const frequency = /^(year|annual)/.test(freqRaw) ? 'annual' : /^month/.test(freqRaw) ? 'monthly' : /^quarter/.test(freqRaw) ? 'quarterly' : /^week/.test(freqRaw) ? 'weekly' : null;
    if (frequency === 'annual' && /\s(19|20)\d{2}$/.test(title)) { title = title.replace(/\s+(19|20)\d{2}$/, ''); notes.push('Year taken out of the name; each year\'s task shows its own year'); }
    if (!title) errors.push('Task name is empty');
    const clientName = String(row.client ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!clientName) errors.push('Client name is empty');
    if (!frequency) errors.push(`Repeat must be Weekly, Monthly, Quarterly or Yearly (found "${row.repeat ?? ''}")`);
    let dueDay = Number(row.dueDay);
    if (frequency === 'weekly') { // a weekday name (Friday, Fri) or 1–7 with 1 = Monday
      const w = String(row.dueDay ?? '').trim().toLowerCase(); const i = WEEKDAYS.findIndex(n => w.length >= 3 && n.toLowerCase().startsWith(w));
      dueDay = i >= 0 ? i + 1 : dueDay; if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 7) errors.push('For weekly tasks, Due on Day must be a weekday such as Friday');
    } else if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) errors.push('Due on day must be 1–31');
    let dueMonth = null, months = '';
    if (frequency === 'annual') { dueMonth = monthOf(row.dueMonth); if (!dueMonth) errors.push('Due in month is missing or not a month'); }
    if (frequency === 'quarterly') {
      const ms = splitNames(row.dueMonth).map(monthOf).filter(Boolean);
      months = (ms.length ? [...new Set(ms)].sort((a, b) => a - b) : [1, 4, 7, 10]).join(',');
      if (!ms.length) notes.push('No months given; using Jan, Apr, Jul, Oct');
    }
    let leadDays = row.leadDays === '' || row.leadDays == null ? 10 : Number(row.leadDays);
    if (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > 60) { errors.push('Days before due must be 0–60'); leadDays = 10; }
    const people = [];
    const names = splitNames(row.assignTo); if (!names.length) errors.push('Assign to is empty');
    for (const n of names) {
      const m = findUser(n);
      if (!m.length) errors.push(`No active person called "${n}" — add them on People first`);
      else if (m.length > 1) errors.push(`More than one person is called "${n}"`);
      else people.push(m[0].id);
    }
    const partners = [];
    for (const n of splitNames(row.partners)) {
      const m = findUser(n).filter(u => u.role === 'partner' || u.role === 'owner');
      if (!m.length) errors.push(`No partner called "${n}"`); else partners.push(m[0].id);
    }
    let catId = null; const catName = String(row.category ?? '').trim();
    if (catName) { const c = cats.get(norm(catName)); if (c) catId = c.id; else { newCats.set(norm(catName), catName.slice(0, 50)); notes.push(`New category "${catName}" will be added`); } }
    const client = clients.get(norm(clientName));
    // A new client is international when the row says so, or names a country other than Pakistan
    const country = String(row.country ?? '').trim().slice(0, 60);
    const wantsIntl = /^(y|yes|true|1|international|intl)$/i.test(String(row.international ?? '').trim()) || (!!country && !/^pak/i.test(country));
    const pending = newClients.get(norm(clientName));
    const scope = client ? (client.scope === 'intl' ? 'intl' : 'local') : pending ? pending.scope : (wantsIntl ? 'intl' : 'local');
    if (clientName && !client && !pending) notes.push(scope === 'intl' ? 'New international client will be added; the people on this row get access' : 'New client will be added');
    if (client && wantsIntl && scope === 'local') notes.push('Client already exists as a local client, so it stays local');
    if (client && client.scope === 'intl') {
      try { checkIntlPeople(client.id, [...people, ...partners]); checkWorkArea(client.id, people); } catch (e) { errors.push(e.message); }
    } else for (const uid of people) {
      const u = users.find(x => x.id === uid);
      if (u.role === 'staff' && u.work_area !== 'both' && u.work_area !== scope) errors.push(`${u.name} works on ${scope === 'intl' ? 'local' : 'international'} clients only`);
    }
    const key = norm(title) + '|' + norm(clientName);
    let status = errors.length ? 'error' : 'ok';
    if (status === 'ok' && seen.has(key)) {
      status = 'skip'; notes.push('Same task and client appear earlier in the file');
      // keep any capital figures the earlier row left blank
      const nc = newClients.get(norm(clientName)), pl = plan.find(x => x.clientKey === norm(clientName));
      for (const [k, val] of [['authorized', cleanMoney(row.authorizedCapital)], ['paid', cleanMoney(row.paidUpCapital)]]) {
        if (!val) continue;
        if (nc && !nc[k]) { nc[k] = val; if (!notes.includes('Capital from this row is kept')) notes.push('Capital from this row is kept'); }
        if (pl && !pl[k]) pl[k] = val;
      }
    }
    if (status === 'ok' && client && existing.has(norm(title) + '|' + client.id)) { status = 'skip'; notes.push('Already set up in Recurring'); }
    seen.add(key);
    if (status === 'ok') {
      if (!client && !newClients.has(norm(clientName))) newClients.set(norm(clientName), { name: clientName, scope, country, access: new Set(), authorized: cleanMoney(row.authorizedCapital), paid: cleanMoney(row.paidUpCapital) });
      const nc = newClients.get(norm(clientName));
      if (nc && nc.scope === 'intl') for (const uid of [...people, ...partners]) if (users.find(x => x.id === uid)?.role !== 'owner') nc.access.add(uid);
      plan.push({ title, clientKey: norm(clientName), catKey: catId ? null : (catName ? norm(catName) : null), catId, people: [...new Set(people)], partners: [...new Set(partners)],
        frequency, dueDay, dueMonth, months, leadDays, authorized: cleanMoney(row.authorizedCapital), paid: cleanMoney(row.paidUpCapital),
        priority: ['high', 'medium', 'low'].includes(norm(row.priority)) ? norm(row.priority) : 'high', notes: String(row.instructions ?? '').trim().slice(0, 2000) });
    }
    return { line, title, client: clientName, status, errors, notes };
  });
  const summary = { ok: plan.length, skip: results.filter(r => r.status === 'skip').length, error: results.filter(r => r.status === 'error').length,
    newClients: newClients.size, newIntlClients: [...newClients.values()].filter(c => c.scope === 'intl').length, newCategories: newCats.size };
  if (!body.commit) return send(res, 200, { results, summary });
  if (!plan.length) throw bad('There is nothing to import. Fix the rows marked with a problem and try again.');
  const ruleIds = tx(() => {
    const now = Date.now();
    for (const [k, name] of newCats) { const r = db.prepare('INSERT INTO categories (name) VALUES (?)').run(name); cats.set(k, { id: Number(r.lastInsertRowid), name }); }
    for (const [k, c] of newClients) {
      const r = db.prepare("INSERT INTO clients (name, entity_type, scope, country, authorized_capital, paid_up_capital, created_at, updated_at) VALUES (?, 'Company', ?, ?, ?, ?, ?, ?)")
        .run(c.name, c.scope, c.country, c.scope === 'intl' ? '' : c.authorized, c.scope === 'intl' ? '' : c.paid, now, now);
      const id = Number(r.lastInsertRowid); clients.set(k, { id, scope: c.scope });
      for (const uid of c.access) db.prepare('INSERT OR IGNORE INTO client_access (client_id, user_id) VALUES (?,?)').run(id, uid);
    }
    const ids = [];
    for (const p of plan) {
      const client = clients.get(p.clientKey);
      // fill in capital on existing clients when it was blank
      if (p.authorized) db.prepare("UPDATE clients SET authorized_capital = ? WHERE id = ? AND authorized_capital = ''").run(p.authorized, client.id);
      if (p.paid) db.prepare("UPDATE clients SET paid_up_capital = ? WHERE id = ? AND paid_up_capital = ''").run(p.paid, client.id);
      const catId = p.catId ?? (p.catKey ? cats.get(p.catKey).id : null);
      const r = db.prepare(`INSERT INTO recurring (title, category_id, client_id, assignee_id, assignee_ids, frequency, due_day, due_month, months, lead_days, priority, notes, partner_ids, created_by, created_at)
                            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(p.title, catId, client.id, p.people[0], p.people.join(','), p.frequency, p.dueDay, p.dueMonth, p.months, p.leadDays, p.priority, p.notes, p.partners.join(','), me.id, now);
      ids.push(Number(r.lastInsertRowid));
    }
    return ids;
  });
  let made = 0; for (const id of ruleIds) made += generateRecurring(id);
  send(res, 200, { results, summary, imported: ruleIds.length, tasksCreated: made });
});
route('PATCH', '/api/recurring/:id', true, async (req, res, body, me, params) => {
  const cur = db.prepare(RULE_SELECT + ' WHERE r.id = ?').get(Number(params.id));
  if (!cur || !canSeeRule(me, cur)) throw new HttpError(404, 'Recurring task not found.');
  if (!canEditRule(me, cur)) throw new HttpError(403, 'You cannot change this recurring task.');
  const f = ruleFields(body, me, cur); const cols = Object.keys(f);
  // Schedule changes start fresh from today so no past deadlines are back-filled
  const sched = ['frequency', 'due_day', 'due_month', 'months'].some(k => k in f && String(f[k]) !== String(cur[k]));
  if (sched || (f.active === 1 && !cur.active)) { f.last_due = cur.last_due > localToday() ? cur.last_due : ''; cols.push('last_due'); }
  if (cols.length) db.prepare(`UPDATE recurring SET ${cols.map(k => k + ' = ?').join(', ')} WHERE id = ?`).run(...cols.map(k => f[k]), cur.id);
  const made = generateRecurring(cur.id);
  send(res, 200, { rule: ruleOut(db.prepare(RULE_SELECT + ' WHERE r.id = ?').get(cur.id), me), created: made });
});
route('DELETE', '/api/recurring/:id', true, async (req, res, body, me, params) => {
  const cur = db.prepare('SELECT * FROM recurring WHERE id = ?').get(Number(params.id));
  if (!cur || !canSeeRule(me, cur)) throw new HttpError(404, 'Recurring task not found.');
  if (!canEditRule(me, cur)) throw new HttpError(403, 'You cannot delete this recurring task.');
  db.prepare('UPDATE tasks SET recurring_id = NULL WHERE recurring_id = ?').run(cur.id);
  db.prepare('DELETE FROM recurring WHERE id = ?').run(cur.id);
  send(res, 200, { ok: true });
});

/* -------------------------------------------------------- static files */
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, urlPath) {
  let p; try { p = decodeURIComponent(urlPath); } catch { res.writeHead(400); return res.end(); }
  if (p === '/' || !path.extname(p)) p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(404); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': ['.html', '.js', '.css'].includes(path.extname(file)) ? 'no-cache' : 'public, max-age=86400' });
    res.end(data);
  });
}

/* ------------------------------------------------ export clients to Excel */
// A small .xlsx writer: a zip of a few XML files, built with node:zlib, so the app still needs no packages.
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function makeZip(files) {
  const zlib = require('node:zlib'); const parts = [], central = []; let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), data = Buffer.from(f.data), comp = zlib.deflateRawSync(data), crc = crc32(data);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(0, 10); h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(0, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(off, 42); central.push(c, name); parts.push(h, name, comp); off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}
const xesc = v => String(v ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
// sheets: [{ name, header: [...], rows: [[...]], widths: [...], money: Set(colIndex) }]
function makeXlsx(sheets) {
  const sheetXml = sh => {
    const rows = [sh.header, ...sh.rows].map((r, ri) => `<row r="${ri + 1}">` + r.map((v, ci) => {
      const ref = colName(ci) + (ri + 1);
      if (ri && sh.money?.has(ci) && v !== '' && v != null && /^-?\d+(\.\d+)?$/.test(String(v))) return `<c r="${ref}" s="2"><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${ri ? ' s="3"' : ' s="1"'}><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
    }).join('') + '</row>').join('');
    const last = colName(sh.header.length - 1) + (sh.rows.length + 1);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
      + (sh.noFreeze ? '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' : '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>')
      + `<cols>${sh.header.map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${sh.widths?.[i] || 16}" customWidth="1"/>`).join('')}</cols>`
      + `<sheetData>${rows}</sheetData>${sh.noFreeze ? '' : `<autoFilter ref="A1:${last}"/>`}</worksheet>`;
  };
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sh, i) => `<sheet name="${xesc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF211F20"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    ...sheets.map((sh, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(sh) })),
  ];
  return makeZip(files);
}
// Owner only. Columns match "Import clients", so a file can be edited and imported back.
// Portal passwords and PINs only when asked for; each one exported is written to the password access log.
route('GET', '/api/clients/export', true, async (req, res, body, me) => {
  if (me.role !== 'owner') throw new HttpError(403, 'Only the owner can export clients.');
  const q = new URL(req.url, 'http://x').searchParams;
  const scope = ['local', 'intl', 'all'].includes(q.get('scope')) ? q.get('scope') : 'all';
  const secrets = q.get('secrets') === '1';
  if (secrets && !CRED_KEY) throw new HttpError(503, 'Passwords cannot be exported because CRED_KEY is not set on the server.');
  const people = new Map(db.prepare('SELECT id, name FROM users').all().map(u => [u.id, u.name]));
  const clients = db.prepare('SELECT * FROM clients ORDER BY active DESC, name COLLATE NOCASE').all();
  const loginsOf = db.prepare('SELECT * FROM client_logins WHERE client_id = ? ORDER BY authority');
  const staffOf = db.prepare('SELECT user_id FROM client_staff WHERE client_id = ?');
  const accessOf = db.prepare('SELECT user_id FROM client_access WHERE client_id = ?');
  const logView = db.prepare('INSERT INTO secret_views (client_id, authority, user_id, viewed_at) VALUES (?,?,?,?)');
  const now = Date.now(); let revealed = 0;
  const open = (c, l, what) => { const v = decrypt(l[what]); if (v) { logView.run(c.id, l.authority + ' (Excel export)', me.id, now); revealed++; } return v; };
  const names = ids => ids.map(id => people.get(id)).filter(Boolean).join(', ');
  const sheets = [];
  const run = () => {
    if (scope !== 'intl') {
      const loc = clients.filter(c => c.scope !== 'intl');
      const header = ['Client Name', 'Client Type', 'Code', 'CNIC', 'NTN', 'STRN', 'Email', 'Phone', 'Contact Person', 'Authorized Capital', 'Paid up Capital', 'Partner in charge', 'Staff', 'Status'];
      for (const a of AUTHORITIES) header.push(`${a} ID`, ...(secrets ? [`${a} Password`, `${a} PIN`] : []));
      header.push('Notes');
      const rows = loc.map(c => {
        const ls = new Map(loginsOf.all(c.id).map(l => [l.authority, l]));
        const r = [c.name, c.entity_type, c.code, c.cnic, c.ntn, c.strn, c.email, c.phone, c.contact_person, c.authorized_capital || '', c.paid_up_capital || '',
          people.get(c.manager_id) || '', names(staffOf.all(c.id).map(x => x.user_id)), c.active ? 'Active' : 'Archived'];
        for (const a of AUTHORITIES) { const l = ls.get(a); r.push(l?.login_id || '', ...(secrets ? [l ? open(c, l, 'secret_enc') : '', l ? open(c, l, 'pin_enc') : ''] : [])); }
        r.push(c.notes); return r;
      });
      const w = [34, 12, 10, 17, 14, 16, 26, 16, 20, 16, 16, 20, 26, 10, ...AUTHORITIES.flatMap(() => secrets ? [16, 16, 8] : [16]), 30];
      sheets.push({ name: 'Local clients', header, rows, widths: w, money: new Set([9, 10]) });
    }
    if (scope !== 'local') {
      const intl = clients.filter(c => c.scope === 'intl');
      const header = ['Client Name', 'Client Type', 'Code', 'Country', 'Tax / registration no.', 'Email', 'Phone', 'Contact Person', 'Partner in charge', 'People who can see it', 'Status', 'Portal logins', 'Notes'];
      const rows = intl.map(c => {
        const ls = loginsOf.all(c.id).map(l => [l.authority + ': ' + (l.login_id || '—'), ...(secrets ? [l.secret_enc ? 'password ' + open(c, l, 'secret_enc') : '', l.pin_enc ? 'PIN ' + open(c, l, 'pin_enc') : ''] : [])].filter(Boolean).join(', '));
        return [c.name, c.entity_type, c.code, c.country || '', c.tax_id || '', c.email, c.phone, c.contact_person, people.get(c.manager_id) || '',
          names(accessOf.all(c.id).map(x => x.user_id)), c.active ? 'Active' : 'Archived', ls.join('\n'), c.notes];
      });
      sheets.push({ name: 'International clients', header, rows, widths: [34, 12, 10, 16, 20, 26, 16, 20, 20, 30, 10, 40, 30] });
    }
    const when = new Date(now).toLocaleString('en-GB', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' });
    sheets.push({ name: 'About this file', noFreeze: true, header: ['Corporate Brilliance Global: client list'], widths: [110], rows: [
      [`Exported by ${me.name} on ${when}.`],
      [secrets ? 'CONFIDENTIAL: this file contains client portal passwords and PINs. Keep it somewhere safe and delete it when you no longer need it. The export was recorded in each client\'s password access log.' : 'Portal passwords and PINs are not included.'],
      ['The Local clients sheet uses the same columns as Import clients, so you can edit it and import it back. Blank cells never erase saved details or logins.'],
    ] });
  };
  if (secrets) tx(run); else run();
  const buf = makeXlsx(sheets);
  const fname = `CBG-Clients-${localToday()}${secrets ? '-CONFIDENTIAL' : ''}.xlsx`;
  res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${fname}"`,
    'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Revealed': String(revealed) });
  res.end(buf);
});

/* ------------------------------------------- hold: waiting for the client */
function holdTask(me, id) {
  const t = db.prepare(TASK_SELECT + ' WHERE t.id = ?').get(id);
  if (!t || !visibleTask(me, t)) throw new HttpError(404, 'Task not found.');
  if (!canEditTask(me, t) && !aIds(t).includes(me.id)) throw new HttpError(403, 'You can only update your own tasks.');
  return t;
}
const sendTask = (res, me, id, extra) => { const t = db.prepare(TASK_SELECT + ' WHERE t.id = ?').get(id); send(res, 200, { task: taskOut(t, me), ...extra }); };
// Put a task on hold (or change the list): items are what the client still has to give
route('PUT', '/api/tasks/:id/hold', true, async (req, res, body, me, params) => {
  const t = holdTask(me, Number(params.id));
  if (t.visibility === 'personal' || !t.client_id) throw bad('Only tasks for a client can wait for the client.');
  if (t.status === 'done') throw bad('This task is already done.');
  if (!Array.isArray(body.items)) throw bad('List what is needed from the client.');
  const items = body.items.map(i => ({ id: i && i.id ? Number(i.id) : null, text: str(i && i.text, 300, 'Item') })).filter(i => i.text);
  if (!items.length) throw bad('Add at least one thing needed from the client.');
  if (items.length > 30) throw bad('Up to 30 items at a time.');
  const note = str(body.note, 1000, 'Message to the client');
  const now = Date.now();
  tx(() => {
    const cur = db.prepare('SELECT id FROM task_requests WHERE task_id = ?').all(t.id).map(r => r.id);
    const keep = items.filter(i => i.id && cur.includes(i.id)).map(i => i.id);
    for (const id of cur) if (!keep.includes(id)) db.prepare('DELETE FROM task_requests WHERE id = ?').run(id);
    for (const i of items) {
      if (i.id && keep.includes(i.id)) db.prepare('UPDATE task_requests SET text = ? WHERE id = ?').run(i.text, i.id);
      else db.prepare('INSERT INTO task_requests (task_id, text, created_by, created_at) VALUES (?,?,?,?)').run(t.id, i.text, me.id, now);
    }
    // a task that wasn't on hold starts a fresh hold; items left over from an earlier hold that were received are cleared
    if (!t.on_hold) db.prepare('DELETE FROM task_requests WHERE task_id = ? AND received_at IS NOT NULL AND created_at < ?').run(t.id, now);
    db.prepare('UPDATE tasks SET on_hold = 1, hold_since = COALESCE(CASE WHEN on_hold = 1 THEN hold_since END, ?), hold_note = ?, updated_at = ?, updated_by = ? WHERE id = ?')
      .run(now, note, now, me.id, t.id);
  });
  sendTask(res, me, t.id);
});
route('POST', '/api/tasks/:id/hold/release', true, async (req, res, body, me, params) => {
  const t = holdTask(me, Number(params.id));
  db.prepare('UPDATE tasks SET on_hold = 0, updated_at = ?, updated_by = ? WHERE id = ?').run(Date.now(), me.id, t.id);
  sendTask(res, me, t.id);
});
// Tick an item as received from the client. When everything is in, the hold ends by itself.
route('POST', '/api/tasks/:id/requests/:rid/received', true, async (req, res, body, me, params) => {
  const t = holdTask(me, Number(params.id));
  const r = db.prepare('SELECT * FROM task_requests WHERE id = ? AND task_id = ?').get(Number(params.rid), t.id);
  if (!r) throw new HttpError(404, 'Item not found.');
  const got = body.received !== false; const now = Date.now(); let released = false;
  tx(() => {
    db.prepare('UPDATE task_requests SET received_at = ?, received_by = ? WHERE id = ?').run(got ? now : null, got ? me.id : null, r.id);
    if (got && t.on_hold && !db.prepare('SELECT 1 FROM task_requests WHERE task_id = ? AND received_at IS NULL').get(t.id)) {
      db.prepare('UPDATE tasks SET on_hold = 0, updated_at = ?, updated_by = ? WHERE id = ?').run(now, me.id, t.id); released = true;
    }
  });
  sendTask(res, me, t.id, { released });
});

/* -------------------------------------------------------- client portal */
const loginTaken = u => !!(db.prepare('SELECT 1 FROM users WHERE username = ?').get(u) || db.prepare('SELECT 1 FROM portal_accounts WHERE username = ?').get(u));
const portalOut = a => ({ name: a.name, username: a.username, mustChange: !!a.must_change });
route('GET', '/api/portal/me', 'portal', async (req, res, body, me) => send(res, 200, { account: portalOut(me), config: { today: localToday() } }));
route('POST', '/api/portal/password', 'portal', async (req, res, body, me) => {
  if (!verifyPassword(String(body.current || ''), me.password_hash)) throw bad('Current password is incorrect.');
  const p = passwordProblem(body.next); if (p) throw bad(p);
  if (body.next === body.current) throw bad('Choose a password different from the current one.');
  db.prepare('UPDATE portal_accounts SET password_hash = ?, must_change = 0 WHERE id = ?').run(hashPassword(body.next), me.id);
  db.prepare('DELETE FROM portal_sessions WHERE account_id = ? AND token_hash <> ?').run(me.id, sha(parseCookies(req)[PORTAL_COOKIE]));
  send(res, 200, { ok: true });
});
// What a client sees: their companies' registration details and the progress of the firm's work for them.
// Never portal passwords, internal instructions, staff progress notes or personal tasks.
route('GET', '/api/portal/dashboard', 'portal', async (req, res, body, me) => {
  const cs = db.prepare(`SELECT c.*, m.name manager_name FROM portal_access pa JOIN clients c ON c.id = pa.client_id LEFT JOIN users m ON m.id = c.manager_id
                         WHERE pa.account_id = ? AND c.active = 1 ORDER BY c.name`).all(me.id);
  const yearAgo = Date.now() - 400 * 864e5;
  const q = db.prepare(`SELECT t.id, t.title, t.status, t.due, t.done_at, t.period, t.created_at, t.client_note, t.client_note_at, t.on_hold, t.hold_since, t.hold_note, t.client_request_by, t.client_request_text, k.name category
                        FROM tasks t LEFT JOIN categories k ON k.id = t.category_id
                        WHERE t.client_id = ? AND t.visibility = 'business' AND (t.status <> 'done' OR t.done_at IS NULL OR t.done_at > ?)
                        ORDER BY (t.status = 'done'), CASE WHEN t.due = '' OR t.due IS NULL THEN 1 ELSE 0 END, t.due, t.done_at DESC`);
  const companies = cs.map(c => ({
    id: c.id, name: c.name, code: c.code, entityType: c.entity_type, ntn: c.ntn, strn: c.strn,
    scope: c.scope === 'intl' ? 'intl' : 'local', country: c.country || '', taxId: c.tax_id || '',
    contactPerson: c.contact_person, phone: c.phone, email: c.email, partnerName: c.manager_name || '',
    tasks: q.all(c.id, yearAgo).map(t => ({ id: t.id, title: t.title, status: t.status, due: t.due || '', doneAt: t.status === 'done' ? t.done_at : null,
      period: t.period || '', category: t.category || '', update: t.client_note || '', updateAt: t.client_note_at || null, createdAt: t.created_at,
      requested: !!t.client_request_by, requestText: t.client_request_by ? t.client_request_text || '' : '',
      onHold: !!t.on_hold && t.status !== 'done', holdSince: t.hold_since || null, holdNote: t.on_hold ? t.hold_note || '' : '',
      requests: t.on_hold && t.status !== 'done' ? requestsOf(t.id).map(r => ({ id: r.id, text: r.text, createdAt: r.createdAt, sentAt: r.clientSentAt, receivedAt: r.receivedAt })) : [] })),
  }));
  send(res, 200, { companies });
});

// The client asks for new work. It becomes a task for the company's partner in charge (or the owner), who can pass it on.
route('POST', '/api/portal/tasks', 'portal', async (req, res, body, me) => {
  const c = db.prepare('SELECT c.* FROM portal_access pa JOIN clients c ON c.id = pa.client_id WHERE pa.account_id = ? AND c.id = ? AND c.active = 1').get(me.id, Number(body.clientId));
  if (!c) throw bad('Choose one of your companies.');
  const title = str(body.title, 150, 'What you need'); if (!title) throw bad('Write what you need.');
  const details = str(body.details, 2000, 'Details');
  let due = str(body.due, 10, 'Date');
  if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || due < localToday())) throw bad('Choose a date from today onwards, or leave it empty.');
  const recent = db.prepare("SELECT COUNT(*) n FROM tasks WHERE client_request_by = ? AND created_at > ?").get(me.id, Date.now() - 864e5).n;
  if (recent >= 20) throw new HttpError(429, 'You have sent many requests today. Please contact us directly.');
  const boss = (c.manager_id && db.prepare("SELECT id FROM users WHERE id = ? AND role IN ('partner','owner') AND active = 1 AND deleted = 0").get(c.manager_id))
    || db.prepare("SELECT id FROM users WHERE role = 'owner' AND active = 1 AND deleted = 0 ORDER BY id LIMIT 1").get();
  if (!boss) throw new HttpError(503, 'Requests cannot be received right now. Please contact us directly.');
  const now = Date.now();
  const id = tx(() => {
    const r = db.prepare(`INSERT INTO tasks (title,notes,priority,due,assignee_id,created_by,created_at,updated_at,updated_by,client_id,visibility,client_request_by,client_request_text)
                          VALUES (?,?,?,?,?,?,?,?,?,?,'business',?,?)`)
      .run(title, details ? 'Client\'s request: ' + details : 'Requested by the client on their portal.', 'medium', due, boss.id, boss.id, now, now, boss.id, c.id, me.id, details);
    setTaskAssignees(Number(r.lastInsertRowid), [boss.id]); return Number(r.lastInsertRowid);
  });
  const who = db.prepare('SELECT name FROM users WHERE id = ?').get(boss.id)?.name || '';
  send(res, 201, { id, sentTo: who });
});

// The client marks a requested item as sent (or takes it back)
route('POST', '/api/portal/requests/:id/sent', 'portal', async (req, res, body, me, params) => {
  const r = db.prepare(`SELECT r.id, t.on_hold, t.status FROM task_requests r JOIN tasks t ON t.id = r.task_id
                        JOIN portal_access pa ON pa.client_id = t.client_id AND pa.account_id = ? JOIN clients c ON c.id = t.client_id AND c.active = 1
                        WHERE r.id = ? AND t.visibility = 'business'`).get(me.id, Number(params.id));
  if (!r || !r.on_hold || r.status === 'done') throw new HttpError(404, 'This item is no longer needed.');
  db.prepare('UPDATE task_requests SET client_sent_at = ? WHERE id = ? AND received_at IS NULL').run(body.sent === false ? null : Date.now(), r.id);
  send(res, 200, { ok: true });
});

/* Managing client portal logins: owner and partners */
const PORTAL_SELECT = 'SELECT a.*, u.name created_by_name FROM portal_accounts a LEFT JOIN users u ON u.id = a.created_by';
function accountOut(a, me) {
  return { id: a.id, username: a.username, name: a.name, email: a.email, phone: a.phone, active: !!a.active, mustChange: !!a.must_change,
    lastLogin: a.last_login, createdAt: a.created_at, createdByName: a.created_by_name || '',
    clientIds: db.prepare('SELECT client_id FROM portal_access WHERE account_id = ?').all(a.id).map(r => r.client_id),
    canDelete: me.role === 'owner' || a.created_by === me.id };
}
function mgmtOnly(me) { if (!['owner', 'partner'].includes(me.role)) throw new HttpError(403, 'Only the owner and partners can manage client portal logins.'); }
// Links to clients this person can't see are left as they are
function setPortalClients(me, accountId, list) {
  if (!Array.isArray(list)) throw bad('Choose the companies this client can see.');
  const vis = visibleClientIds(me); const want = [...new Set(list.map(Number))];
  for (const id of want) if (!db.prepare('SELECT 1 FROM clients WHERE id = ?').get(id) || (vis && !vis.includes(id))) throw bad('One of the chosen companies is not available.');
  const keep = vis ? db.prepare('SELECT client_id FROM portal_access WHERE account_id = ?').all(accountId).map(r => r.client_id).filter(id => !vis.includes(id)) : [];
  if (!want.length && !keep.length) throw bad('Tick at least one company.');
  db.prepare('DELETE FROM portal_access WHERE account_id = ?').run(accountId);
  const ins = db.prepare('INSERT INTO portal_access (account_id, client_id) VALUES (?,?)'); for (const id of [...want, ...keep]) ins.run(accountId, id);
}
function portalFields(body) {
  const f = {};
  if ('name' in body) { f.name = str(body.name, 100, 'Name'); if (!f.name) throw bad('Enter the client\'s name.'); }
  if ('email' in body) { f.email = str(body.email, 120, 'Email'); if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw bad('Email address doesn\'t look right.'); }
  if ('phone' in body) f.phone = str(body.phone, 40, 'Phone');
  return f;
}
route('GET', '/api/portal-accounts', true, async (req, res, body, me) => {
  mgmtOnly(me);
  send(res, 200, { accounts: db.prepare(PORTAL_SELECT + ' ORDER BY a.name').all().map(a => accountOut(a, me)) });
});
route('POST', '/api/portal-accounts', true, async (req, res, body, me) => {
  mgmtOnly(me);
  const f = portalFields({ name: '', ...body }); const username = str(body.username, 40, 'Login ID');
  if (!/^[A-Za-z0-9._@-]{3,40}$/.test(username)) throw bad('Login ID must be 3–40 letters, numbers, dots, dashes or underscores.');
  if (loginTaken(username)) throw bad('That login ID is already taken.');
  const p = passwordProblem(body.password); if (p) throw bad(p);
  const id = tx(() => {
    const r = db.prepare('INSERT INTO portal_accounts (username,password_hash,name,email,phone,created_by,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(username, hashPassword(body.password), f.name, f.email || '', f.phone || '', me.id, Date.now());
    setPortalClients(me, Number(r.lastInsertRowid), body.clientIds || []); return Number(r.lastInsertRowid);
  });
  send(res, 201, { account: accountOut(db.prepare(PORTAL_SELECT + ' WHERE a.id = ?').get(id), me) });
});
route('PATCH', '/api/portal-accounts/:id', true, async (req, res, body, me, params) => {
  mgmtOnly(me);
  const a = db.prepare('SELECT * FROM portal_accounts WHERE id = ?').get(Number(params.id)); if (!a) throw new HttpError(404, 'Client login not found.');
  const sets = portalFields(body); let endSessions = false;
  if ('username' in body) {
    const u = str(body.username, 40, 'Login ID');
    if (!/^[A-Za-z0-9._@-]{3,40}$/.test(u)) throw bad('Login ID must be 3–40 letters, numbers, dots, dashes or underscores.');
    const ex = db.prepare('SELECT id FROM portal_accounts WHERE username = ?').get(u);
    if ((ex && ex.id !== a.id) || db.prepare('SELECT 1 FROM users WHERE username = ?').get(u)) throw bad('That login ID is already taken.');
    sets.username = u;
  }
  if ('password' in body) { const p = passwordProblem(body.password); if (p) throw bad(p); sets.password_hash = hashPassword(body.password); sets.must_change = 1; endSessions = true; }
  if ('active' in body) { sets.active = body.active ? 1 : 0; if (!body.active) endSessions = true; }
  tx(() => {
    const keys = Object.keys(sets);
    if (keys.length) db.prepare(`UPDATE portal_accounts SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map(k => sets[k]), a.id);
    if ('clientIds' in body) setPortalClients(me, a.id, body.clientIds);
    if (endSessions) db.prepare('DELETE FROM portal_sessions WHERE account_id = ?').run(a.id);
  });
  send(res, 200, { account: accountOut(db.prepare(PORTAL_SELECT + ' WHERE a.id = ?').get(a.id), me) });
});
route('DELETE', '/api/portal-accounts/:id', true, async (req, res, body, me, params) => {
  mgmtOnly(me);
  const a = db.prepare('SELECT * FROM portal_accounts WHERE id = ?').get(Number(params.id)); if (!a) throw new HttpError(404, 'Client login not found.');
  if (me.role !== 'owner' && a.created_by !== me.id) throw new HttpError(403, 'Only the owner or the partner who made this login can delete it.');
  db.prepare('DELETE FROM portal_accounts WHERE id = ?').run(a.id);
  send(res, 200, { ok: true });
});

/* --------------------------------------------------------------- server */
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
};
const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, url.pathname);
  }
  try {
    if (req.method !== 'GET' && req.headers['x-cbg'] !== '1') throw new HttpError(403, 'Request blocked.');
    const r = routes.find(r => r.method === req.method && r.re.test(url.pathname));
    if (!r) throw new HttpError(404, 'Not found.');
    const params = url.pathname.match(r.re).groups || {};
    let me = null;
    if (r.auth === 'portal') {
      me = portalUser(req);
      if (!me) throw new HttpError(401, 'Please sign in.');
      if (me.must_change && url.pathname !== '/api/portal/password' && url.pathname !== '/api/portal/me') throw new HttpError(403, 'Choose a new password first.');
    } else if (r.auth) {
      me = sessionUser(req);
      if (!me) throw new HttpError(401, 'Please sign in.');
      if (me.must_change && url.pathname !== '/api/me/password' && url.pathname !== '/api/me') throw new HttpError(403, 'Choose a new password first.');
    }
    const body = req.method === 'GET' ? {} : await readJson(req);
    await r.fn(req, res, body, me, params);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500 && !(e instanceof HttpError)) console.error(e);
    send(res, status, { error: status === 500 && !(e instanceof HttpError) ? 'Something went wrong on the server.' : e.message });
  }
});

generateRecurring();
setInterval(() => { try { generateRecurring(); } catch (e) { console.error('Recurring task generator:', e); } }, 3600e3).unref();
server.listen(PORT, () => console.log(`Corporate Brilliance Global — Clients and Employee Tasks Management running on http://localhost:${PORT}`));
