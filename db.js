require('dotenv').config();
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

function applySchema(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      discord_id TEXT UNIQUE NOT NULL,
      username TEXT NOT NULL,
      avatar TEXT,
      balance REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      platform TEXT NOT NULL,
      title TEXT,
      order_nr TEXT NOT NULL,
      date TEXT NOT NULL,
      sold_date TEXT,
      buy_price REAL NOT NULL DEFAULT 0,
      sell_price REAL,
      status TEXT NOT NULL CHECK(status IN ('Gekauft','Lager','Verkauft')),
      tracking TEXT,
      image TEXT,
      owned INTEGER NOT NULL DEFAULT 0,
      is_lot INTEGER NOT NULL DEFAULT 0,
      parent_id INTEGER,
      part_price REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS shared_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER UNIQUE NOT NULL REFERENCES users(id),
      invite_token TEXT UNIQUE NOT NULL
    );

    CREATE TABLE IF NOT EXISTS view_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      view_id INTEGER NOT NULL REFERENCES shared_views(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      role TEXT NOT NULL CHECK(role IN ('read','edit')),
      UNIQUE(view_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      date TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'Sonstiges',
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function applyMigrations(db) {
  try { db.exec(`ALTER TABLE items ADD COLUMN sell_platform TEXT;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN title TEXT;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN owned INTEGER NOT NULL DEFAULT 0;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN is_lot INTEGER NOT NULL DEFAULT 0;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN parent_id INTEGER;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN part_price REAL;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN sold_date TEXT;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN segment TEXT NOT NULL DEFAULT 'reselling';`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN shipping_cost REAL NOT NULL DEFAULT 0;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN lot_qty INTEGER;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN part_shipping REAL;`); } catch (_) {}
  // Erstattung an den Kaeufer (z.B. Ware nicht angekommen); NULL = keine
  try { db.exec(`ALTER TABLE items ADD COLUMN refund_amount REAL;`); } catch (_) {}
  try { db.exec(`ALTER TABLE items ADD COLUMN refund_date TEXT;`); } catch (_) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN balance REAL NOT NULL DEFAULT 0;`); } catch (_) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN goal_title TEXT;`); } catch (_) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN goal_target REAL;`); } catch (_) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN goal_current REAL NOT NULL DEFAULT 0;`); } catch (_) {}
  try { db.exec(`ALTER TABLE users ADD COLUMN goal_unit TEXT NOT NULL DEFAULT 'eur';`); } catch (_) {}
  // Privat-Modus: standardmaessig AN, damit Teilen bewusst freigeschaltet werden muss.
  try { db.exec(`ALTER TABLE users ADD COLUMN private_mode INTEGER NOT NULL DEFAULT 1;`); } catch (_) {}
}

let db;

if (process.env.NODE_ENV !== 'test') {
  const dataDir = path.join(__dirname, 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir);
  db = new DatabaseSync(path.join(dataDir, 'resell.db'));
  applySchema(db);
  applyMigrations(db);
}

module.exports = { applySchema, applyMigrations, get db() { return db; } };