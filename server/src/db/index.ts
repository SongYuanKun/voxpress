import { config } from '../config/index.js';
import { openDatabase } from './openDatabase.js';

export { openDatabase } from './openDatabase.js';

export const db = openDatabase(config.dbPath, config.uploadDir);
