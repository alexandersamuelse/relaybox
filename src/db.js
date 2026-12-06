const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const file = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'relaybox.db');
fs.mkdirSync(path.dirname(file), { recursive: true });

const db = new DatabaseSync(file);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  company TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'starter',
  sub_status TEXT NOT NULL DEFAULT 'trialing',
  trial_ends_at INTEGER,
  current_period_end INTEGER,
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mailboxes (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  from_name TEXT,
  email TEXT NOT NULL,
  imap_host TEXT, imap_port INTEGER, imap_secure INTEGER,
  smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER,
  username TEXT NOT NULL,
  password_enc TEXT NOT NULL,
  last_uid INTEGER NOT NULL DEFAULT 0,
  uid_validity TEXT,
  last_checked_at INTEGER,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS automations (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  webhook_token TEXT UNIQUE,
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  automation_id INTEGER REFERENCES automations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL,           -- sent | simulated | skipped | error
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_user_time ON runs(user_id, created_at);
CREATE INDEX IF NOT EXISTS runs_auto_time ON runs(automation_id, created_at);

CREATE TABLE IF NOT EXISTS reply_log (
  automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reply_log_lookup ON reply_log(automation_id, sender, sent_at);
`);

module.exports = db;
