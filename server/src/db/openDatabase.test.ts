import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';

/** Pre-PR#1 schema: no platform/photo columns; quantity INTEGER. */
function seedLegacyDatabase(dbPath: string) {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE express_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_request_id TEXT UNIQUE NOT NULL,
      tracking_number TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      original_json TEXT NOT NULL,
      custom_json TEXT NOT NULL,
      source_type TEXT DEFAULT 'manual',
      sync_status TEXT DEFAULT 'synced',
      status INTEGER DEFAULT 1,
      created_by TEXT,
      deleted_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_tracking_number ON express_records(tracking_number);
    CREATE INDEX IF NOT EXISTS idx_status_created ON express_records(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sync_status ON express_records(sync_status);

    CREATE TABLE express_record_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id INTEGER NOT NULL,
      item_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit TEXT DEFAULT '',
      is_original INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(record_id) REFERENCES express_records(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_item_name ON express_record_items(item_name);
    CREATE INDEX IF NOT EXISTS idx_record_id ON express_record_items(record_id);
  `);

  const payloadA = JSON.stringify({ items: [{ name: '黄金', quantity: 1, unit: '克' }] });
  const payloadB = JSON.stringify({ items: [{ name: '白银', quantity: 3, unit: '克' }] });
  db.prepare(
    `INSERT INTO express_records (client_request_id, tracking_number, raw_text, original_json, custom_json)
     VALUES (?, ?, ?, ?, ?)`
  ).run('req-legacy-1', 'SF1001', '黄金 1 克', payloadA, payloadA);
  db.prepare(
    `INSERT INTO express_records (client_request_id, tracking_number, raw_text, original_json, custom_json)
     VALUES (?, ?, ?, ?, ?)`
  ).run('req-legacy-2', 'YT2002', '白银 3 克', payloadB, payloadB);
  db.prepare(
    `INSERT INTO express_record_items (record_id, item_name, quantity, unit, is_original)
     VALUES (?, ?, ?, ?, ?)`
  ).run(1, '黄金', 1, '克', 1);
  db.prepare(
    `INSERT INTO express_record_items (record_id, item_name, quantity, unit, is_original)
     VALUES (?, ?, ?, ?, ?)`
  ).run(2, '白银', 3, '克', 1);
  db.close();
}

function assertUpgraded(db: Database.Database) {
  const recordColumns = (db.pragma('table_info(express_records)') as Array<{ name: string }>).map((c) => c.name);
  assert.ok(recordColumns.includes('platform'));
  assert.ok(recordColumns.includes('platform_order_note'));
  assert.ok(recordColumns.includes('weighing_photo'));
  assert.ok(recordColumns.includes('packing_photo'));

  const quantityCol = (db.pragma('table_info(express_record_items)') as Array<{ name: string; type: string }>)
    .find((column) => column.name === 'quantity');
  assert.equal(quantityCol?.type.toUpperCase(), 'REAL');

  const indexNames = (
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_platform_order_note'`).all() as Array<{ name: string }>
  ).map((row) => row.name);
  assert.deepEqual(indexNames, ['idx_platform_order_note']);

  const records = db.prepare(
    'SELECT id, client_request_id, tracking_number FROM express_records ORDER BY id'
  ).all();
  assert.deepEqual(records, [
    { id: 1, client_request_id: 'req-legacy-1', tracking_number: 'SF1001' },
    { id: 2, client_request_id: 'req-legacy-2', tracking_number: 'YT2002' }
  ]);

  const items = db.prepare(
    'SELECT id, record_id, item_name, quantity, unit, is_original FROM express_record_items ORDER BY id'
  ).all();
  assert.deepEqual(items, [
    { id: 1, record_id: 1, item_name: '黄金', quantity: 1, unit: '克', is_original: 1 },
    { id: 2, record_id: 2, item_name: '白银', quantity: 3, unit: '克', is_original: 1 }
  ]);
}

test('db/index startup upgrades legacy DB and is idempotent', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'voxpress-startup-'));
  const dbPath = path.join(directory, 'express.db');
  const uploadDir = path.join(directory, 'uploads');
  const overrides = {
    NODE_ENV: 'test',
    DB_PATH: dbPath,
    UPLOAD_DIR: uploadDir,
    TRUST_PROXY: '',
    REVERSE_PROXY: 'false'
  };
  const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));

  try {
    seedLegacyDatabase(dbPath);
    Object.assign(process.env, overrides);

    // Real production entry: dist/db/index.js runs openDatabase(config.dbPath, uploadDir).
    const { db, openDatabase }: typeof import('./index.js') = await import(
      new URL('../../dist/db/index.js', import.meta.url).href
    );
    assert.equal(db.name, dbPath);
    assertUpgraded(db);
    db.close();

    const second = openDatabase(dbPath, uploadDir);
    assertUpgraded(second);
    second.close();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test('db/index startup creates fresh schema with platform index', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'voxpress-startup-fresh-'));
  const dbPath = path.join(directory, 'express.db');
  const uploadDir = path.join(directory, 'uploads');

  try {
    const { openDatabase }: typeof import('./openDatabase.js') = await import(
      new URL('../../dist/db/openDatabase.js', import.meta.url).href
    );
    const db = openDatabase(dbPath, uploadDir);
    const recordColumns = (db.pragma('table_info(express_records)') as Array<{ name: string }>).map((c) => c.name);
    assert.ok(recordColumns.includes('platform_order_note'));
    const quantityCol = (db.pragma('table_info(express_record_items)') as Array<{ name: string; type: string }>)
      .find((column) => column.name === 'quantity');
    assert.equal(quantityCol?.type.toUpperCase(), 'REAL');
    const index = db.prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_platform_order_note'`
    ).get() as { sql: string } | undefined;
    assert.ok(index?.sql?.includes('platform_order_note'));
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
