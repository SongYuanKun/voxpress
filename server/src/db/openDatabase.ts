import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from './migrate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const schemaPath = fs.existsSync(path.join(__dirname, 'schema.sql'))
  ? path.join(__dirname, 'schema.sql')
  : path.resolve(__dirname, '../../src/db/schema.sql');

/** Same sequence as production boot: schema.sql then runMigrations. */
export function openDatabase(dbPath: string, uploadDir: string): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(path.join(uploadDir, 'photos'), { recursive: true });

  const database = new Database(dbPath);
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');

  const schema = fs.readFileSync(schemaPath, 'utf8');
  database.exec(schema);
  runMigrations(database);
  return database;
}
