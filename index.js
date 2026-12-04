/**
 * Host half of dsh-calendar-lite.
 *
 * Single source of truth for tasks, stored in a SQLite database under
 * `<DSH_HOME>/storages/calendar-lite/calendar-lite.db` (node:sqlite, built into
 * Electron's Node — zero native dependencies).
 *
 * Routes (loopback + same-origin only):
 *
 *   GET  /calendar-lite/state?from=YYYY-MM-DD&to=YYYY-MM-DD
 *   POST /calendar-lite/mutate   { op: add|update|toggle|remove|..., ... }
 *   POST /calendar-lite/open-data-dir
 *
 * On first run a legacy `data.json` (if any) is imported and renamed to
 * `data.json.migrated`, so the JSON era stays recoverable.
 */

import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROUTE_STATE = '/calendar-lite/state';
const ROUTE_TAGS = '/calendar-lite/tags';
const ROUTE_MUTATE = '/calendar-lite/mutate';
const ROUTE_OPEN_DIR = '/calendar-lite/open-data-dir';
const ROUTE_REFRESH_HOLIDAYS = '/calendar-lite/refresh-holidays';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_SOURCE = path.join(PLUGIN_DIR, 'skills', 'cltask', 'SKILL.md');

const HOLIDAY_API = 'https://api.jiejiariapi.com/v1/holidays/';
const HOLIDAY_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const DSH_HOME = process.env.DSH_HOME || path.join(homedir(), '.dsh');
const STORE_DIR = path.join(DSH_HOME, 'storages', 'calendar-lite');
const DB_FILE = path.join(STORE_DIR, 'calendar-lite.db');
const LEGACY_FILE = path.join(STORE_DIR, 'data.json');

const VERSION = 2;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const MAX_TITLE = 200;
const MAX_NOTE = 5000;
const MAX_TAGS = 20;
const MAX_TAG_LEN = 24;
const MAX_TAG_POOL = 50;
const MAX_BODY = 256 * 1024;

const SEED_TAGS = [
  '工作',
  '个人',
  '学习',
  '生活',
  '重要',
  '一般',
  '待办',
  '回顾',
  '其他',
];

/**
 * Holidays shipped with the plugin (2026, generated from the domestic API).
 * Only used to seed an empty database — after that SQLite is the single source
 * of truth and the network refresh updates the table directly.
 */
const SEED_HOLIDAYS = {
  '2026-01-01': { off: 1, name: '元旦' },
  '2026-01-02': { off: 1, name: '元旦' },
  '2026-01-03': { off: 1, name: '元旦' },
  '2026-01-04': { off: 0, name: '元旦' },
  '2026-02-10': { off: -1, name: '北小年' },
  '2026-02-11': { off: -1, name: '南小年' },
  '2026-02-14': { off: 0, name: '春节' },
  '2026-02-15': { off: 1, name: '春节' },
  '2026-02-16': { off: 1, name: '除夕' },
  '2026-02-17': { off: 1, name: '春节' },
  '2026-02-18': { off: 1, name: '春节' },
  '2026-02-19': { off: 1, name: '春节' },
  '2026-02-20': { off: 1, name: '春节' },
  '2026-02-21': { off: 1, name: '春节' },
  '2026-02-22': { off: 1, name: '春节' },
  '2026-02-23': { off: 1, name: '春节' },
  '2026-02-28': { off: 0, name: '春节' },
  '2026-04-04': { off: 1, name: '清明节' },
  '2026-04-05': { off: 1, name: '清明节' },
  '2026-04-06': { off: 1, name: '清明节' },
  '2026-05-01': { off: 1, name: '劳动节' },
  '2026-05-02': { off: 1, name: '劳动节' },
  '2026-05-03': { off: 1, name: '劳动节' },
  '2026-05-04': { off: 1, name: '劳动节' },
  '2026-05-05': { off: 1, name: '劳动节' },
  '2026-05-09': { off: 0, name: '劳动节' },
  '2026-06-19': { off: 1, name: '端午节' },
  '2026-06-20': { off: 1, name: '端午节' },
  '2026-06-21': { off: 1, name: '端午节' },
  '2026-09-20': { off: 0, name: '国庆节' },
  '2026-09-25': { off: 1, name: '中秋节' },
  '2026-09-26': { off: 1, name: '中秋节' },
  '2026-09-27': { off: 1, name: '中秋节' },
  '2026-10-01': { off: 1, name: '国庆节' },
  '2026-10-02': { off: 1, name: '国庆节' },
  '2026-10-03': { off: 1, name: '国庆节' },
  '2026-10-04': { off: 1, name: '国庆节' },
  '2026-10-05': { off: 1, name: '国庆节' },
  '2026-10-06': { off: 1, name: '国庆节' },
  '2026-10-07': { off: 1, name: '国庆节' },
  '2026-10-10': { off: 0, name: '国庆节' },
};

let db = null;

/* ------------------------------------------------------------------ utils */

function pad2(value) {
  return value < 10 ? '0' + value : String(value);
}

function todayKey() {
  const now = new Date();
  return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
}

function newId() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function sameOrigin(req) {
  const origin = req.headers && req.headers.origin;
  if (!origin) return true; // same-origin fetches may omit it
  try {
    const parsed = new URL(origin);
    return parsed.host === String(req.headers.host || '');
  } catch {
    return false;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isItem(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.title === 'string' && DATE_RE.test(String(value.date));
}

function normalizeTags(input) {
  const list = Array.isArray(input) ? input : [];
  const out = [];
  for (const raw of list) {
    const value = String(raw == null ? '' : raw).trim().slice(0, MAX_TAG_LEN);
    if (!value) continue;
    if (!out.includes(value)) out.push(value);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function normalizeDoneAt(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (DATE_RE.test(text)) return text + 'T12:00:00+08:00';
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function normalizeItem(raw, base) {
  const prev = base || {};
  const title = String(raw.title != null ? raw.title : prev.title == null ? '' : prev.title).trim().slice(0, MAX_TITLE);
  if (!title) throw new Error('title is required');
  const date = String(raw.date != null ? raw.date : prev.date == null ? todayKey() : prev.date).trim();
  if (!DATE_RE.test(date)) throw new Error('date must be YYYY-MM-DD');
  const time = String(raw.time != null ? raw.time : prev.time == null ? '' : prev.time).trim();
  if (time && !TIME_RE.test(time)) throw new Error('time must be HH:MM or empty');
  const note = String(raw.note != null ? raw.note : prev.note == null ? '' : prev.note).slice(0, MAX_NOTE);
  const tags = raw.tags != null ? normalizeTags(raw.tags) : Array.isArray(prev.tags) ? prev.tags : [];
  const done = typeof raw.done === 'boolean' ? raw.done : prev.done === true;
  const deleted = typeof raw.deleted === 'boolean' ? raw.deleted : prev.deleted === true;
  const sortOrder = typeof raw.sortOrder === 'number' ? raw.sortOrder : typeof prev.sortOrder === 'number' ? prev.sortOrder : 0;
  const doneAt = done
    ? raw.doneAt != null
      ? normalizeDoneAt(raw.doneAt) || prev.doneAt || new Date().toISOString()
      : prev.doneAt || new Date().toISOString()
    : null;
  return {
    id: prev.id || newId(),
    title,
    date,
    time,
    note,
    tags,
    done,
    doneAt,
    deleted,
    deletedAt: deleted ? prev.deletedAt || new Date().toISOString() : null,
    sortOrder,
    createdAt: prev.createdAt || new Date().toISOString(),
    source: prev.source || 'local',
    externalId: prev.externalId || null,
  };
}

/* --------------------------------------------------------------------- db */

function ensureDb() {
  if (db) return db;
  fs.mkdirSync(STORE_DIR, { recursive: true });
  const fresh = !fs.existsSync(DB_FILE);
  db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      done INTEGER NOT NULL DEFAULT 0,
      done_at TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT,
      source TEXT NOT NULL DEFAULT 'local',
      external_id TEXT
    );
    CREATE TABLE IF NOT EXISTS tags (
      name TEXT PRIMARY KEY,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS item_tags (
      item_id TEXT NOT NULL,
      tag_name TEXT NOT NULL,
      PRIMARY KEY (item_id, tag_name)
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS holidays (
      date TEXT PRIMARY KEY,
      is_off INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      target TEXT,
      wage INTEGER NOT NULL DEFAULT 1,
      year INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_items_date ON items(date);
    CREATE INDEX IF NOT EXISTS idx_items_done_at ON items(done_at);
    CREATE INDEX IF NOT EXISTS idx_items_deleted ON items(deleted);
    CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag_name);
  `);
  if (fresh) {
    seedTags();
    migrateLegacyJson();
  }
  seedHolidaysIfEmpty();
  cleanupTrash();
  return db;
}

/** Seed the holidays table from the bundled constant when it is empty. */
function seedHolidaysIfEmpty() {
  const total = db.prepare('SELECT COUNT(*) AS n FROM holidays').get().n;
  if (total > 0) return;
  db.exec('BEGIN');
  try {
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO holidays (date, is_off, name, target, wage, year) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const date of Object.keys(SEED_HOLIDAYS)) {
      const value = SEED_HOLIDAYS[date];
      stmt.run(date, value.off, value.name, null, 1, Number(date.slice(0, 4)));
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function listHolidays() {
  return db
    .prepare('SELECT date, is_off, name FROM holidays ORDER BY date ASC')
    .all()
    .map((row) => ({ date: row.date, state: row.is_off, name: row.name }));
}

/** Fetch one year from the domestic holiday API and normalize it. */
async function fetchYearHolidays(year) {
  const res = await fetch(HOLIDAY_API + year, { headers: { 'user-agent': HOLIDAY_UA } });
  if (!res.ok) throw new Error('holiday api HTTP ' + res.status);
  const data = await res.json();
  const out = {};
  for (const day of Object.keys(data || {})) {
    const value = data[day] || {};
    const parts = day.split('-').map(Number);
    const weekday = new Date(parts[0], parts[1] - 1, parts[2]).getDay(); // 0 = Sunday
    const isWeekend = weekday === 0 || weekday === 6;
    let state;
    if (value.isOffDay) state = 1;
    else if (isWeekend) state = 0;
    else state = -1;
    out[day] = { off: state, name: String(value.name || '') };
  }
  return out;
}

/** Write fetched holidays straight into the table (the single source of truth). */
function saveHolidays(fresh) {
  const entries = Object.keys(fresh || {});
  if (!entries.length) return 0;
  db.exec('BEGIN');
  try {
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO holidays (date, is_off, name, target, wage, year) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const date of entries) {
      const value = fresh[date] || {};
      // is_off: 1 = 放假, 0 = 调休补班, -1 = 普通节日（只显示蓝条）
      stmt.run(date, Number(value.off) || 0, String(value.name || ''), null, 1, Number(date.slice(0, 4)));
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return entries.length;
}

/** Silent boot-time check: fetch the current year and the next one if missing. */
async function ensureHolidayData() {
  const thisYear = new Date().getFullYear();
  for (const year of [thisYear, thisYear + 1]) {
    try {
      const row = db.prepare('SELECT COUNT(*) AS n FROM holidays WHERE year = ?').get(year);
      if (row && row.n > 0) continue;
      const fresh = await fetchYearHolidays(year);
      saveHolidays(fresh);
      console.info('[calendar-lite] auto-fetched holidays for ' + year);
    } catch (error) {
      console.warn('[calendar-lite] holiday auto-fetch failed for ' + year + ':', error && error.message);
    }
  }
}

async function refreshHolidays() {
  const thisYear = new Date().getFullYear();
  const updated = {};
  for (const year of [thisYear, thisYear + 1]) {
    try {
      const fresh = await fetchYearHolidays(year);
      saveHolidays(fresh);
      updated[year] = Object.keys(fresh).length;
    } catch (error) {
      updated[year] = 0;
    }
  }
  return { updated, total: listHolidays().length };
}

function seedTags() {
  if (countTags() > 0) return;
  const stmt = db.prepare('INSERT OR IGNORE INTO tags (name, sort_order) VALUES (?, ?)');
  SEED_TAGS.forEach((name, index) => stmt.run(name, index));
}

function countTags() {
  return db.prepare('SELECT COUNT(*) AS n FROM tags').get().n;
}

/** One-shot import of the legacy JSON store, then park the file aside. */
function migrateLegacyJson() {
  if (!fs.existsSync(LEGACY_FILE)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'));
    const items = Array.isArray(parsed && parsed.items) ? parsed.items.filter(isItem) : [];
    const tags = Array.isArray(parsed && parsed.tags) && parsed.tags.length ? parsed.tags : SEED_TAGS;
    db.exec('BEGIN');
    try {
      const tagStmt = db.prepare('INSERT OR IGNORE INTO tags (name, sort_order) VALUES (?, ?)');
      tags.forEach((name, index) => tagStmt.run(String(name), index));
      for (const raw of items) {
        const item = normalizeItem(raw);
        if (raw.doneAt) item.doneAt = String(raw.doneAt);
        if (raw.createdAt) item.createdAt = String(raw.createdAt);
        writeItem(item);
      }
      const settings = parsed && parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {};
      for (const key of Object.keys(settings)) {
        writeSetting(key, settings[key]);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    fs.renameSync(LEGACY_FILE, LEGACY_FILE + '.migrated');
    console.info('[calendar-lite] migrated legacy data.json -> calendar-lite.db (' + items.length + ' items)');
  } catch (error) {
    console.warn('[calendar-lite] legacy migration failed:', error && error.message);
  }
}

function cleanupTrash() {
  const settings = readSettings();
  const days = Number(settings.trashRetentionDays) || 0;
  if (days <= 0) return;
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const removable = db.prepare('SELECT id FROM items WHERE deleted = 1 AND (deleted_at IS NULL OR deleted_at < ?)').all(cutoff);
  if (!removable.length) return;
  db.exec('BEGIN');
  try {
    const delTags = db.prepare('DELETE FROM item_tags WHERE item_id = ?');
    const delItem = db.prepare('DELETE FROM items WHERE id = ?');
    for (const row of removable) {
      delTags.run(row.id);
      delItem.run(row.id);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    console.warn('[calendar-lite] trash cleanup failed:', error && error.message);
  }
}

/* --------------------------------------------------------------- read/write */

function rowToItem(row) {
  return {
    id: row.id,
    title: row.title,
    date: row.date,
    time: row.time || '',
    note: row.note || '',
    tags: [],
    done: row.done === 1,
    doneAt: row.done_at || null,
    deleted: row.deleted === 1,
    deletedAt: row.deleted_at || null,
    sortOrder: row.sort_order || 0,
    createdAt: row.created_at || null,
    source: row.source || 'local',
    externalId: row.external_id || null,
  };
}

function ensureTag(name) {
  const exists = db.prepare('SELECT 1 FROM tags WHERE name = ?').get(name);
  if (exists) return;
  const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM tags').get().m;
  db.prepare('INSERT OR IGNORE INTO tags (name, sort_order) VALUES (?, ?)').run(name, max + 1);
  const total = countTags();
  if (total > MAX_TAG_POOL) {
    const overflow = db.prepare('SELECT name FROM tags ORDER BY sort_order ASC LIMIT ?').all(total - MAX_TAG_POOL);
    const del = db.prepare('DELETE FROM tags WHERE name = ?');
    const delLinks = db.prepare('DELETE FROM item_tags WHERE tag_name = ?');
    for (const row of overflow) {
      del.run(row.name);
      delLinks.run(row.name);
    }
  }
}

function writeItem(item) {
  db.prepare(
    `INSERT OR REPLACE INTO items
       (id, title, date, time, note, done, done_at, deleted, deleted_at, sort_order, created_at, source, external_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    item.id,
    item.title,
    item.date,
    item.time || '',
    item.note || '',
    item.done ? 1 : 0,
    item.doneAt || null,
    item.deleted ? 1 : 0,
    item.deletedAt || null,
    item.sortOrder || 0,
    item.createdAt || null,
    item.source || 'local',
    item.externalId || null,
  );
  db.prepare('DELETE FROM item_tags WHERE item_id = ?').run(item.id);
  for (const tag of item.tags || []) {
    ensureTag(tag);
    db.prepare('INSERT OR IGNORE INTO item_tags (item_id, tag_name) VALUES (?, ?)').run(item.id, tag);
  }
}

function deleteItemRow(id) {
  db.prepare('DELETE FROM item_tags WHERE item_id = ?').run(id);
  db.prepare('DELETE FROM items WHERE id = ?').run(id);
}

function getItem(id) {
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) return null;
  const item = rowToItem(row);
  item.tags = db.prepare('SELECT tag_name FROM item_tags WHERE item_id = ? ORDER BY tag_name').all(id).map((r) => r.tag_name);
  return item;
}

function listTags() {
  return db.prepare('SELECT name FROM tags ORDER BY sort_order ASC, name ASC').all().map((row) => row.name);
}

function readSettings() {
  const out = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    try {
      out[row.key] = row.value == null ? null : JSON.parse(row.value);
    } catch {
      out[row.key] = row.value;
    }
  }
  return out;
}

function writeSetting(key, value) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}

/* ------------------------------------------------------------------- state */

function listState(query) {
  ensureDb();
  const from = query.from && DATE_RE.test(query.from) ? query.from : '';
  const to = query.to && DATE_RE.test(query.to) ? query.to : '';
  const clauses = [];
  const params = [];
  if (from) {
    clauses.push('i.date >= ?');
    params.push(from);
  }
  if (to) {
    clauses.push('i.date <= ?');
    params.push(to);
  }
  const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
  const rows = db
    .prepare(
      `SELECT i.*, it.tag_name FROM items i
         LEFT JOIN item_tags it ON it.item_id = i.id${where}
        ORDER BY i.date ASC, i.sort_order ASC, i.id ASC`,
    )
    .all(...params);

  const map = new Map();
  for (const row of rows) {
    let item = map.get(row.id);
    if (!item) {
      item = rowToItem(row);
      map.set(row.id, item);
    }
    if (row.tag_name) item.tags.push(row.tag_name);
  }
  return {
    ok: true,
    version: VERSION,
    tags: listTags(),
    items: Array.from(map.values()),
    settings: readSettings(),
    holidays: listHolidays(),
    dataPath: DB_FILE,
  };
}

/* ------------------------------------------------------------------ mutate */

function mutate(payload) {
  ensureDb();
  const input = payload && typeof payload === 'object' ? payload : {};
  const op = String(input.op || '');
  let result = null;

  if (op === 'add') {
    const item = normalizeItem(input);
    if (typeof input.sortOrder !== 'number') {
      const max = db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM items WHERE date = ? AND deleted = 0')
        .get(item.date).m;
      item.sortOrder = max + 1;
    }
    writeItem(item);
    result = item;
  } else if (op === 'update') {
    const id = String(input.id || '');
    const prev = getItem(id);
    if (!prev) throw new Error('item not found');
    const item = normalizeItem(input, prev);
    writeItem(item);
    result = item;
  } else if (op === 'toggle') {
    const id = String(input.id || '');
    const prev = getItem(id);
    if (!prev) throw new Error('item not found');
    const done = input.done === true || (input.done !== false && !prev.done);
    const item = { ...prev, done, doneAt: done ? new Date().toISOString() : null };
    writeItem(item);
    result = item;
  } else if (op === 'remove') {
    const id = String(input.id || '');
    const prev = getItem(id);
    if (!prev) throw new Error('item not found');
    const item = { ...prev, deleted: true, deletedAt: new Date().toISOString() };
    writeItem(item);
    result = item;
  } else if (op === 'restore') {
    const id = String(input.id || '');
    const prev = getItem(id);
    if (!prev) throw new Error('item not found');
    const item = { ...prev, deleted: false, deletedAt: null };
    writeItem(item);
    result = item;
  } else if (op === 'purge') {
    const id = String(input.id || '');
    if (!id) throw new Error('id is required');
    deleteItemRow(id);
    result = { id };
  } else if (op === 'purgeAll') {
    const rows = db.prepare('SELECT id FROM items WHERE deleted = 1').all();
    db.exec('BEGIN');
    try {
      for (const row of rows) deleteItemRow(row.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    result = { purgeAll: true, removed: rows.length };
  } else if (op === 'reorder') {
    const ids = Array.isArray(input.ids) ? input.ids.map(String) : [];
    const dateValue = String(input.date || '');
    if (!dateValue || !ids.length) throw new Error('date and ids are required');
    db.exec('BEGIN');
    try {
      const stmt = db.prepare('UPDATE items SET sort_order = ? WHERE id = ? AND date = ?');
      ids.forEach((id, index) => stmt.run(index, id, dateValue));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    result = { reordered: ids.length };
  } else if (op === 'addTag') {
    const name = String(input.name || '').trim().slice(0, MAX_TAG_LEN);
    if (!name) throw new Error('name is required');
    ensureTag(name);
    result = { name };
  } else if (op === 'renameTag') {
    const from = String(input.from || '').trim();
    const to = String(input.to || '').trim().slice(0, MAX_TAG_LEN);
    if (!from || !to) throw new Error('from and to are required');
    if (from !== to) {
      db.exec('BEGIN');
      try {
        const exists = db.prepare('SELECT 1 FROM tags WHERE name = ?').get(to);
        if (!exists) {
          const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM tags').get().m;
          db.prepare('INSERT INTO tags (name, sort_order) VALUES (?, ?)').run(to, max + 1);
        }
        db.prepare('UPDATE item_tags SET tag_name = ? WHERE tag_name = ?').run(to, from);
        db.prepare('DELETE FROM tags WHERE name = ?').run(from);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    result = { from, to };
  } else if (op === 'deleteTag') {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('name is required');
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM item_tags WHERE tag_name = ?').run(name);
      db.prepare('DELETE FROM tags WHERE name = ?').run(name);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    result = { name };
  } else if (op === 'pinTag') {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('name is required');
    if (!db.prepare('SELECT 1 FROM tags WHERE name = ?').get(name)) {
      ensureTag(name);
    }
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE tags SET sort_order = sort_order + 1').run();
      db.prepare('UPDATE tags SET sort_order = 0 WHERE name = ?').run(name);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    result = { name };
  } else if (op === 'setSettings') {
    const incoming = input.settings && typeof input.settings === 'object' ? input.settings : {};
    db.exec('BEGIN');
    try {
      for (const key of Object.keys(incoming)) writeSetting(key, incoming[key]);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    result = { settings: readSettings() };
  } else if (op === 'importItems') {
    const list = Array.isArray(input.items) ? input.items : [];
    if (!list.length) throw new Error('items is required');
    const imported = [];
    for (const raw of list) {
      const item = normalizeItem(raw);
      if (raw.doneAt) item.doneAt = String(raw.doneAt);
      if (raw.createdAt) item.createdAt = String(raw.createdAt);
      imported.push(item);
    }
    db.exec('BEGIN');
    try {
      if (input.mode === 'replace') {
        for (const row of db.prepare('SELECT id FROM items').all()) deleteItemRow(row.id);
      }
      for (const item of imported) writeItem(item);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    result = { imported: imported.length, mode: input.mode === 'replace' ? 'replace' : 'append' };
  } else {
    throw new Error('unknown op: ' + op);
  }

  return { ok: true, item: result, tags: listTags(), settings: readSettings() };
}

/* ------------------------------------------------------------------ query */

function queryTasks(params) {
  ensureDb();
  const input = params || {};
  const from = input.from ? String(input.from) : '';
  const to = input.to ? String(input.to) : '';
  const wanted = Array.isArray(input.tags) ? input.tags.map(String) : [];
  const done = typeof input.done === 'boolean' ? input.done : null;
  const keyword = String(input.keyword || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(500, Number(input.limit) || 50));

  const rows = db
    .prepare(
      `SELECT i.*, it.tag_name FROM items i
         LEFT JOIN item_tags it ON it.item_id = i.id
        ORDER BY i.date ASC, i.sort_order ASC, i.id ASC`,
    )
    .all();
  const map = new Map();
  for (const row of rows) {
    let item = map.get(row.id);
    if (!item) {
      item = rowToItem(row);
      map.set(row.id, item);
    }
    if (row.tag_name) item.tags.push(row.tag_name);
  }

  let list = Array.from(map.values());
  if (from) list = list.filter((item) => item.date >= from);
  if (to) list = list.filter((item) => item.date <= to);
  if (done !== null) list = list.filter((item) => item.done === done);
  if (wanted.length) list = list.filter((item) => wanted.some((tag) => item.tags.includes(tag)));
  if (keyword) {
    list = list.filter((item) => (item.title + ' ' + (item.note || '')).toLowerCase().includes(keyword));
  }

  const byTag = {};
  if (input.groupByTag) {
    for (const tag of wanted.length ? wanted : listTags()) {
      byTag[tag] = list.filter((item) => item.tags.includes(tag)).length;
    }
  }

  return {
    count: list.length,
    byTag,
    items: input.countOnly
      ? []
      : list.slice(0, limit).map((item) => ({
          id: item.id,
          title: item.title,
          date: item.date,
          done: item.done,
          doneAt: item.doneAt,
          tags: item.tags,
        })),
  };
}

/* ------------------------------------------------------------------- tools */

const ITEM_PROPERTIES = {
  title: { type: 'string' },
  date: { type: 'string' },
  done: { type: 'boolean' },
  doneAt: { type: 'string' },
  tags: { type: 'array', items: { type: 'string' } },
  note: { type: 'string' },
};

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
};

const TOOL_DEFS = [
  {
    name: 'calendar_add',
    description:
      '在日历里新增一条任务。date 用 YYYY-MM-DD（省略=今天）；done=true 表示已完成，doneAt 省略时记为当天中午。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['title'],
      properties: {
        title: { type: 'string', description: '任务标题（已提炼，不含日期与标签）' },
        date: { type: 'string', description: '日期 YYYY-MM-DD，默认今天' },
        done: { type: 'boolean', description: '是否已完成，默认 false' },
        doneAt: { type: 'string', description: '完成日期 YYYY-MM-DD 或 ISO（仅 done=true 时生效）' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签名数组' },
        note: { type: 'string', description: '正文/备注' },
      },
    },
    output: JSON_OUTPUT,
    async execute(args) {
      const result = mutate({ op: 'add', ...args });
      return { ok: true, item: result.item };
    },
  },
  {
    name: 'calendar_add_many',
    description: '批量新增任务（一次事务写入），适合一次记录多条工作。返回写入条数。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          items: { type: 'object', additionalProperties: false, required: ['title'], properties: ITEM_PROPERTIES },
          description: '任务数组，字段同 calendar_add',
        },
      },
    },
    output: JSON_OUTPUT,
    async execute(args) {
      const list = Array.isArray(args.items) ? args.items : [];
      const result = mutate({ op: 'importItems', mode: 'append', items: list });
      return { ok: true, imported: result.item.imported };
    },
  },
  {
    name: 'calendar_query',
    description: '按日期范围、标签、完成状态或关键词查询任务；countOnly 只返回数量，groupByTag 返回各标签计数。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        from: { type: 'string', description: '起始日期 YYYY-MM-DD（含）' },
        to: { type: 'string', description: '结束日期 YYYY-MM-DD（含）' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签数组（任选其一匹配）' },
        done: { type: 'boolean', description: 'true=只看已完成，false=只看未完成，省略=全部' },
        keyword: { type: 'string', description: '标题/正文关键词' },
        countOnly: { type: 'boolean', description: '只返回计数，不返回列表' },
        groupByTag: { type: 'boolean', description: '按标签分组计数' },
        limit: { type: 'number', description: '返回列表条数上限，默认 50' },
      },
    },
    output: JSON_OUTPUT,
    async execute(args) {
      return { ok: true, ...queryTasks(args) };
    },
  },
  {
    name: 'calendar_update',
    description: '修改一条任务（按 id）：标题、日期、标签、备注、完成状态；deleted 传 false 可从回收站恢复。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: '任务 id' },
        title: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        done: { type: 'boolean' },
        doneAt: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        note: { type: 'string' },
        deleted: { type: 'boolean', description: 'true=移入回收站，false=从回收站恢复' },
      },
    },
    output: JSON_OUTPUT,
    async execute(args) {
      const result = mutate({ op: 'update', ...args });
      return { ok: true, item: result.item };
    },
  },
  {
    name: 'calendar_remove',
    description: '删除一条任务（软删除进回收站，可用 calendar_update 的 deleted=false 恢复）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: '任务 id' },
      },
    },
    output: JSON_OUTPUT,
    async execute(args) {
      const result = mutate({ op: 'remove', id: args.id });
      return { ok: true, item: result.item };
    },
  },
];

/* ------------------------------------------------------------------- host */

export const inject = ['webServer', 'tools'];

export function apply(ctx) {
  const webServer = ctx.get('webServer');
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn('[calendar-lite] webServer unavailable, routes not registered');
    return;
  }

  try {
    ensureDb();
    ensureHolidayData().catch(() => {});
  } catch (error) {
    console.warn('[calendar-lite] database init failed:', error && error.message);
  }

  ctx.effect(
    () =>
      webServer.register({
        kind: 'exact',
        path: ROUTE_REFRESH_HOLIDAYS,
        handler: async (req, res) => {
          try {
            if (req.method !== 'POST') {
              sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
              return;
            }
            if (!sameOrigin(req)) {
              sendJson(res, 403, { ok: false, error: 'forbidden' });
              return;
            }
            const result = await refreshHolidays();
            sendJson(res, 200, { ok: true, ...result });
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String((error && error.message) || error) });
          }
        },
      }),
    'calendar-lite refresh holidays route',
  );

  ctx.effect(
    () => {
      const disposers = TOOL_DEFS.map((tool) => ctx.tools.register(tool));
      return () => {
        for (const dispose of disposers) dispose();
      };
    },
    'calendar-lite agent tools',
  );

  // Ship the /cltask skill with the plugin: keep a copy under <DSH_HOME>/skills so
  // the filesystem skill provider picks it up without extra manual steps.
  try {
    if (fs.existsSync(SKILL_SOURCE)) {
      const targetDir = path.join(DSH_HOME, 'skills', 'cltask');
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(SKILL_SOURCE, path.join(targetDir, 'SKILL.md'));
    }
  } catch (error) {
    console.warn('[calendar-lite] skill sync failed:', error && error.message);
  }

  ctx.effect(
    () =>
      webServer.register({
        kind: 'exact',
        path: ROUTE_STATE,
        handler: async (req, res) => {
          try {
            if (req.method !== 'GET') {
              sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
              return;
            }
            if (!sameOrigin(req)) {
              sendJson(res, 403, { ok: false, error: 'forbidden' });
              return;
            }
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            const query = {};
            for (const key of ['from', 'to']) {
              const value = url.searchParams.get(key);
              if (value) query[key] = value;
            }
            sendJson(res, 200, listState(query));
          } catch (error) {
            sendJson(res, 400, { ok: false, error: String((error && error.message) || error) });
          }
        },
      }),
    'calendar-lite state route',
  );

  ctx.effect(
    () =>
      webServer.register({
        kind: 'exact',
        path: ROUTE_TAGS,
        handler: async (req, res) => {
          try {
            if (req.method !== 'GET') {
              sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
              return;
            }
            if (!sameOrigin(req)) {
              sendJson(res, 403, { ok: false, error: 'forbidden' });
              return;
            }
            sendJson(res, 200, { ok: true, tags: listTags() });
          } catch (error) {
            sendJson(res, 400, { ok: false, error: String((error && error.message) || error) });
          }
        },
      }),
    'calendar-lite tags route',
  );

  ctx.effect(
    () =>
      webServer.register({
        kind: 'exact',
        path: ROUTE_OPEN_DIR,
        handler: async (req, res) => {
          try {
            if (req.method !== 'POST') {
              sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
              return;
            }
            if (!sameOrigin(req)) {
              sendJson(res, 403, { ok: false, error: 'forbidden' });
              return;
            }
            fs.mkdirSync(STORE_DIR, { recursive: true });
            spawn('explorer.exe', [STORE_DIR], { detached: true, stdio: 'ignore' }).unref();
            sendJson(res, 200, { ok: true });
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String((error && error.message) || error) });
          }
        },
      }),
    'calendar-lite open data dir route',
  );

  ctx.effect(
    () =>
      webServer.register({
        kind: 'exact',
        path: ROUTE_MUTATE,
        handler: async (req, res) => {
          try {
            if (req.method !== 'POST') {
              sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
              return;
            }
            if (!sameOrigin(req)) {
              sendJson(res, 403, { ok: false, error: 'forbidden' });
              return;
            }
            const text = await readBody(req);
            const payload = text ? JSON.parse(text) : {};
            sendJson(res, 200, mutate(payload));
          } catch (error) {
            sendJson(res, 400, { ok: false, error: String((error && error.message) || error) });
          }
        },
      }),
    'calendar-lite mutate route',
  );
}
