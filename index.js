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
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROUTE_STATE = '/calendar-lite/state';
const ROUTE_TAGS = '/calendar-lite/tags';
const ROUTE_MUTATE = '/calendar-lite/mutate';
const ROUTE_OPEN_DIR = '/calendar-lite/open-data-dir';
const ROUTE_REFRESH_HOLIDAYS = '/calendar-lite/refresh-holidays';
const ROUTE_SUMMARY = '/calendar-lite/summary';
const ROUTE_DIDA_SCAN = '/calendar-lite/dida-scan';
const ROUTE_DIDA_IMPORT = '/calendar-lite/dida-import';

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

/* --------------------------------------------------- summary date helpers */

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Local calendar date for a key or an ISO timestamp (`2026-12-08T12:00:00+08:00`). */
function dateKeyOf(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    return value.getFullYear() + '-' + pad2(value.getMonth() + 1) + '-' + pad2(value.getDate());
  }
  if (value == null) return '';
  const text = String(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (text.length <= 10) return match ? match[0] : '';
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return match ? match[0] : '';
  return parsed.getFullYear() + '-' + pad2(parsed.getMonth() + 1) + '-' + pad2(parsed.getDate());
}

function parseDateKey(key) {
  const match = DATE_KEY_RE.exec(String(key || ''));
  if (!match) return null;
  // Noon avoids DST edge cases flipping the calendar day.
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
}

function shiftDays(date, days) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0);
  next.setDate(next.getDate() + days);
  return next;
}

function localToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
}

/** Monday-based unless the user starts weeks on Sunday. */
function weekStartDow(weekStart) {
  return weekStart === 'sun' ? 0 : 1;
}

function fmtMonthDay(key) {
  const date = parseDateKey(key);
  if (!date) return key;
  return date.getMonth() + 1 + '月' + date.getDate() + '日';
}

const SUMMARY_RANGE_KINDS = [
  'today', 'yesterday', 'tomorrow',
  'thisWeek', 'lastWeek', 'nextWeek',
  'thisMonth', 'lastMonth', 'custom',
];

/**
 * The single source of truth for summary windows, shared by the host tool and the
 * in-app summary view. `weekStart` follows the user's setting so "this week" can
 * never disagree between the two surfaces.
 */
function summaryRangeFor(kind, fromKey, toKey, weekStart) {
  const base = localToday();
  const startDow = weekStartDow(weekStart);
  const offset = (base.getDay() - startDow + 7) % 7;
  const weekStartDate = shiftDays(base, -offset);
  let from = base;
  let to = base;
  switch (kind) {
    case 'yesterday':
      from = shiftDays(base, -1);
      to = from;
      break;
    case 'tomorrow':
      from = shiftDays(base, 1);
      to = from;
      break;
    case 'thisWeek':
      from = weekStartDate;
      to = shiftDays(weekStartDate, 6);
      break;
    case 'lastWeek':
      from = shiftDays(weekStartDate, -7);
      to = shiftDays(weekStartDate, -1);
      break;
    case 'nextWeek':
      from = shiftDays(weekStartDate, 7);
      to = shiftDays(weekStartDate, 13);
      break;
    case 'thisMonth':
      from = new Date(base.getFullYear(), base.getMonth(), 1, 12, 0, 0, 0);
      to = new Date(base.getFullYear(), base.getMonth() + 1, 0, 12, 0, 0, 0);
      break;
    case 'lastMonth':
      from = new Date(base.getFullYear(), base.getMonth() - 1, 1, 12, 0, 0, 0);
      to = new Date(base.getFullYear(), base.getMonth(), 0, 12, 0, 0, 0);
      break;
    case 'custom': {
      const parsedFrom = parseDateKey(fromKey) || base;
      const parsedTo = parseDateKey(toKey) || parsedFrom;
      from = parsedFrom;
      to = parsedTo;
      if (from > to) {
        const swap = from;
        from = to;
        to = swap;
      }
      break;
    }
    case 'today':
    default:
      break;
  }
  return { kind, fromKey: dateKeyOf(from), toKey: dateKeyOf(to) };
}

function summaryRangeLabel(range) {
  const { kind, fromKey, toKey } = range;
  const single = fromKey === toKey;
  const span = single ? fmtMonthDay(fromKey) : fmtMonthDay(fromKey) + ' - ' + fmtMonthDay(toKey);
  const names = {
    today: '今天',
    yesterday: '昨天',
    tomorrow: '明天',
    thisWeek: '本周',
    lastWeek: '上周',
    nextWeek: '下周',
    thisMonth: '本月',
    lastMonth: '上月',
    custom: '自定义',
  };
  const name = names[kind] || '范围';
  if (kind === 'today' || kind === 'yesterday' || kind === 'tomorrow' || kind === 'custom') {
    return name + ' ' + span;
  }
  return name + ' ' + span;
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

function readBody(req, limit) {
  const max = Number(limit) > 0 ? Number(limit) : MAX_BODY;
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) {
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
  // The library can be opened by more than one process (host + ad-hoc read-only
  // tools). Without busy_timeout a WAL write collision fails immediately with
  // SQLITE_BUSY instead of waiting a moment.
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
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
    CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag_name);
    -- Composite indexes lead with deleted (0 on almost every row on its own is
    -- useless) so the two hottest queries read in index order and skip the
    -- TEMP B-TREE sort: "undeleted + date range" (plus sort_order, which the
    -- calendar's own ORDER BY date, sort_order needs) and "undeleted + not done".
    CREATE INDEX IF NOT EXISTS idx_items_deleted_date_sort ON items(deleted, date, sort_order);
    CREATE INDEX IF NOT EXISTS idx_items_deleted_done_date ON items(deleted, done, date);
    -- Superseded by the composite indexes above (deleted is their prefix).
    DROP INDEX IF EXISTS idx_items_deleted;
    -- Never shipped; guard against the two-column variant from interim builds.
    DROP INDEX IF EXISTS idx_items_deleted_date;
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
  // Recycle-bin rows used to leak into every agent query: two tasks with the same
  // title looked like duplicates when one of them had already been deleted.
  // Deleted rows are excluded unless the caller explicitly asks for them.
  const includeDeleted = input.includeDeleted === true;

  const rows = db
    .prepare(
      `SELECT i.*, it.tag_name FROM items i
         LEFT JOIN item_tags it ON it.item_id = i.id
        ${includeDeleted ? '' : 'WHERE i.deleted = 0'}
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
          deleted: item.deleted,
        })),
  };
}

/* ----------------------------------------------------------------- summary */

/** Every live item with its tags; the summary window filters in memory. */
function listAllItems() {
  ensureDb();
  const rows = db
    .prepare(
      `SELECT i.*, it.tag_name FROM items i
         LEFT JOIN item_tags it ON it.item_id = i.id
        WHERE i.deleted = 0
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
  return Array.from(map.values());
}

function summaryItemView(item) {
  return {
    id: item.id,
    title: item.title,
    date: item.date,
    done: item.done === true,
    doneAt: item.doneAt || null,
    // Ready-to-show local date: slicing the ISO string would drift across midnight
    // whenever the stored timestamp carries a different offset than the viewer.
    doneDate: item.done && item.doneAt ? dateKeyOf(item.doneAt) : null,
    tags: item.tags || [],
  };
}

/**
 * Summary statistics with one fixed set of rules:
 * - completed rows are matched by the LOCAL DATE OF `doneAt` (a task dated last
 *   week but ticked today belongs to this week);
 * - unfinished rows are matched by `date`;
 * - rows inside the recycle bin never count.
 */
function summaryTasks(params) {
  ensureDb();
  const input = params || {};
  const settings = readSettings();
  const weekStart = input.weekStart === 'sun' ? 'sun' : input.weekStart === 'mon' ? 'mon' : settings.weekStart === 'sun' ? 'sun' : 'mon';
  const kind = SUMMARY_RANGE_KINDS.includes(input.range) ? input.range : 'thisWeek';
  const range = summaryRangeFor(kind, input.from, input.to, weekStart);

  const tagMode = ['all', 'has', 'none', 'some'].includes(input.tagMode) ? input.tagMode : 'all';
  const wanted = Array.isArray(input.tags) ? input.tags.map(String) : [];
  const status = ['all', 'done', 'undone'].includes(input.status)
    ? input.status
    : input.statusDone === false && input.statusUndone !== false
      ? 'undone'
      : input.statusUndone === false && input.statusDone !== false
        ? 'done'
        : 'all';
  const limit = Math.max(1, Math.min(1000, Number(input.limit) || 500));

  const passTag = (item) => {
    const tags = item.tags || [];
    if (tagMode === 'has') return tags.length > 0;
    if (tagMode === 'none') return tags.length === 0;
    if (tagMode === 'some') return wanted.length === 0 ? true : tags.some((tag) => wanted.includes(tag));
    return true;
  };

  const all = listAllItems();
  const inWindow = (key) => key >= range.fromKey && key <= range.toKey;

  const doneAll = status === 'undone'
    ? []
    : all
        .filter((item) => item.done && inWindow(dateKeyOf(item.doneAt)) && passTag(item))
        .sort((a, b) => String(b.doneAt || '').localeCompare(String(a.doneAt || '')));

  const undoneAll = status === 'done'
    ? []
    : all
        .filter((item) => !item.done && inWindow(item.date) && passTag(item))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  return {
    range: kind,
    from: range.fromKey,
    to: range.toKey,
    rangeLabel: summaryRangeLabel(range),
    weekStart,
    doneCount: doneAll.length,
    undoneCount: undoneAll.length,
    doneItems: doneAll.slice(0, limit).map(summaryItemView),
    undoneItems: undoneAll.slice(0, limit).map(summaryItemView),
    itemsTruncated: doneAll.length > limit || undoneAll.length > limit,
  };
}

const ITEM_PROPERTIES = {
  title: { type: 'string' },
  date: { type: 'string' },
  done: { type: 'boolean' },
  doneAt: { type: 'string' },
  tags: { type: 'array', items: { type: 'string' } },
  note: { type: 'string' },
};

const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 日期给人看：今年显示「12月8日（周一）」，跨年显示「2027-01-05（周二）」。 */
function formatDayLabel(date) {
  if (!date) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date));
  if (!m) return String(date);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return String(date);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const base = sameYear ? `${Number(m[2])}月${Number(m[3])}日` : `${m[1]}-${m[2]}-${m[3]}`;
  return `${base}（${WEEK_CN[d.getDay()]}）`;
}

/** 一条任务给人看：○ 标题 — 12月8日（周一）#标签；回收站条目带 [回收站] 前缀 */
function itemLine(item, opts) {
  if (!item) return '';
  const hideTrash = !!(opts && opts.hideTrash);
  const showId = !!(opts && opts.showId);
  const parts = [];
  if (item.deleted && !hideTrash) parts.push('[回收站]');
  parts.push(item.done ? '✓' : '○');
  parts.push(item.title || '(无标题)');
  if (item.date) parts.push('— ' + formatDayLabel(item.date));
  if (item.done && item.doneAt) parts.push('完成于 ' + String(item.doneAt).slice(0, 10));
  if (Array.isArray(item.tags) && item.tags.length) parts.push(item.tags.map((t) => '#' + t).join(' '));
  // Agent callers need the id to follow up with calendar_update / calendar_remove.
  if (showId && item.id) parts.push('id=' + item.id);
  return parts.join(' ');
}

function textResult(text) {
  return [{ type: 'text', text }];
}

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
};

export const TOOL_DEFS = [
  {
    name: 'calendar_add',
    description:
      '在日历里新增一条任务。date 用 YYYY-MM-DD（省略=今天）；done=true 表示已完成，doneAt 省略时记为当天中午。新增前先用 calendar_query 按标题关键词查重（含已完成；范围：最近几个月 + 未来已预记的条目），避免记重复；刻意重复（如同名不同月）时在回显里说明。',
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
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => textResult(value && value.item ? `已记录：${itemLine(value.item)}` : '新增失败'),
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `记录任务：${String((args && args.title) || '').slice(0, 40)}`,
      kind: 'write',
    }),
    async execute(args) {
      const result = mutate({ op: 'add', ...args });
      return { ok: true, item: result.item };
    },
  },
  {
    name: 'calendar_add_many',
    description: '批量新增任务（一次事务写入），适合一次记录多条工作。返回写入条数。批量写入前同样先用 calendar_query 按标题关键词查重（含已完成）。',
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
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => {
        const n = (value && value.imported) || 0;
        const list = (value && Array.isArray(value.items)) ? value.items : [];
        if (!n) return textResult('没有写入任务');
        return textResult(`已记录 ${n} 条：\n` + list.map((it, i) => `${i + 1}. ${itemLine(it)}`).join('\n'));
      },
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `批量记录 ${Array.isArray(args && args.items) ? args.items.length : 0} 条任务`,
      kind: 'write',
    }),
    async execute(args) {
      const list = Array.isArray(args.items) ? args.items : [];
      const result = mutate({ op: 'importItems', mode: 'append', items: list });
      return { ok: true, imported: result.item.imported, items: list };
    },
  },
  {
    name: 'calendar_query',
    description:
      '按日期范围、标签、完成状态或关键词查询任务。默认不含回收站条目；countOnly 只返回数量，groupByTag 返回各标签计数，includeDeleted=true 才把已删除的条目一起返回。只问未完成待办传 done=false。向用户汇报例行待办时：只列当月、上个月及逾期未完成的，更远的未来待办不逐条列出；用户按主题/关键词查历史时照常全列。',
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
        includeDeleted: {
          type: 'boolean',
          description: '默认 false 不含回收站；true 时把已删除条目一起返回（仅在排查“是不是重复了”这类问题时使用，结果里 deleted=true 即为回收站条目）',
        },
        limit: { type: 'number', description: '返回列表条数上限，默认 50，最大 500' },
      },
    },
    output: {
      // DSH validates tool schemas against a restricted JSON Schema subset: only
      // type/oneOf/properties/required/boolean-additionalProperties/items/enum/const
      // plus annotations. Object-valued additionalProperties and minimum/maximum
      // are rejected, and a rejection kills the whole plugin at load time — so the
      // shape is described here instead of enforced.
      schema: {
        type: 'object',
        additionalProperties: true,
        description:
          'count=命中总数；byTag=各标签计数（groupByTag=true 时）；items=任务数组，元素含 id/title/date(YYYY-MM-DD)/done/doneAt/tags/deleted(true 表示回收站条目，仅 includeDeleted=true 时出现)',
      },
      render: (args, value) => {
        const v = value || {};
        const items = Array.isArray(v.items) ? v.items : [];
        const grouped = !!(v.byTag && Object.keys(v.byTag).length);
        // Zero-count tags are noise: grouping answers "which tags are in use".
        const tagKeys = grouped ? Object.keys(v.byTag).filter((k) => v.byTag[k] > 0) : [];
        const total = v.count || items.length;
        const lines = [items.length && items.length < total ? `共 ${total} 条（显示前 ${items.length} 条）` : `共 ${total} 条`];
        if (tagKeys.length) lines.push('按标签：' + tagKeys.map((k) => `${k} ${v.byTag[k]}`).join(' / '));
        else if (grouped) lines.push('按标签：无');
        // A grouped call asked for the tally, not the rows — don't bury it.
        const listRows = !(grouped && args && args.groupByTag);
        if (listRows) for (const it of items) lines.push(itemLine(it, { showId: true }));
        return textResult(lines.join('\n'));
      },
    },
    async execute(args) {
      return { ok: true, ...queryTasks(args) };
    },
  },
  {
    name: 'calendar_summary',
    description:
      '按固定口径统计一个时间范围内的任务（做日报/周报/回顾时用它，不要自己用 calendar_query 拼统计）。已完成的命中规则是「完成时间的本地日期落在范围内」——上周日期、本周才勾掉的任务算本周；未完成的命中规则是「任务日期落在范围内」；回收站条目不计。range 支持 today/yesterday/tomorrow/thisWeek/lastWeek/nextWeek/thisMonth/lastMonth/custom，本周类范围跟随设置里的每周起始日。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        range: {
          type: 'string',
          enum: ['today', 'yesterday', 'tomorrow', 'thisWeek', 'lastWeek', 'nextWeek', 'thisMonth', 'lastMonth', 'custom'],
          description: '时间范围，默认 thisWeek',
        },
        from: { type: 'string', description: '自定义起始日 YYYY-MM-DD（range=custom 时生效）' },
        to: { type: 'string', description: '自定义结束日 YYYY-MM-DD（range=custom 时生效）' },
        tagMode: {
          type: 'string',
          enum: ['all', 'has', 'none', 'some'],
          description: '标签筛选：all=全部（默认）、has=有标签、none=无标签、some=指定标签',
        },
        tags: { type: 'array', items: { type: 'string' }, description: 'tagMode=some 时指定的标签数组' },
        status: {
          type: 'string',
          enum: ['all', 'done', 'undone'],
          description: '状态：all=全部（默认）、done=只看已完成、undone=只看未完成',
        },
        limit: { type: 'number', description: '每组返回条数上限，默认 500，最大 1000' },
        format: {
          type: 'string',
          enum: ['json', 'text'],
          description: 'text=直接返回可粘贴的回顾文本；不传则返回带 id 的紧凑清单',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        description:
          'range/from/to=实际窗口（YYYY-MM-DD）；rangeLabel=人类可读范围；weekStart=mon|sun；doneCount/undoneCount=数量；doneItems=已完成（按 doneAt 倒序）、undoneItems=未完成（按 date 升序），元素含 id/title/date/done/doneAt/tags；itemsTruncated=是否被 limit 截断',
      },
      render: (args, value) => {
        const v = value || {};
        const asText = !!(args && args.format === 'text');
        const label = String(v.rangeLabel || '');
        const doneItems = Array.isArray(v.doneItems) ? v.doneItems : [];
        const undoneItems = Array.isArray(v.undoneItems) ? v.undoneItems : [];
        const tagsOf = (item) => (Array.isArray(item.tags) && item.tags.length ? ' ' + item.tags.map((t) => '#' + t).join(' ') : '');
        const dayOf = (item) => formatDayLabel(item.done && item.doneAt && asText ? dateKeyOf(item.doneAt) : item.date);
        const lines = [];
        if (asText) {
          lines.push(label + '：');
          lines.push('已完成 ' + (v.doneCount || 0) + ' 项');
          for (const item of doneItems) lines.push('· ' + dayOf(item) + ' ' + (item.title || '(无标题)') + tagsOf(item));
          lines.push('未完成 ' + (v.undoneCount || 0) + ' 项');
          for (const item of undoneItems) lines.push('· ' + dayOf(item) + ' ' + (item.title || '(无标题)') + tagsOf(item));
          if (!doneItems.length && !undoneItems.length) lines.push('（这个范围内没有任务）');
        } else {
          lines.push(label + '：已完成 ' + (v.doneCount || 0) + ' 项，未完成 ' + (v.undoneCount || 0) + ' 项');
          for (const item of doneItems) lines.push('✓ ' + dayOf(item) + ' ' + (item.title || '(无标题)') + tagsOf(item) + ' id=' + item.id);
          for (const item of undoneItems) lines.push('○ ' + dayOf(item) + ' ' + (item.title || '(无标题)') + tagsOf(item) + ' id=' + item.id);
        }
        if (v.itemsTruncated) lines.push('（超出上限，只列了前 ' + doneItems.length + '/' + undoneItems.length + ' 段）');
        return textResult(lines.join('\n'));
      },
    },
    async execute(args) {
      return { ok: true, ...summaryTasks(args) };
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
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => {
        const item = value && value.item;
        if (!item) return textResult('修改失败');
        const changes = [];
        if (args && args.title !== undefined) changes.push(`标题→${item.title}`);
        if (args && args.date !== undefined) changes.push(`日期→${formatDayLabel(item.date)}`);
        if (args && args.done !== undefined) changes.push(item.done ? '标记已完成' : '标记未完成');
        if (args && args.deleted === true) changes.push('移入回收站');
        if (args && args.deleted === false) changes.push('从回收站恢复');
        if (args && args.tags !== undefined) {
          changes.push('标签→' + ((item.tags || []).map((t) => '#' + t).join(' ') || '无'));
        }
        if (args && args.note !== undefined) changes.push('备注已更新');
        return textResult(`已修改：${itemLine(item)}` + (changes.length ? `\n改动：${changes.join('，')}` : ''));
      },
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `修改任务：${String((args && args.title) || (args && args.id) || '').slice(0, 40)}`,
      kind: 'write',
    }),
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
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) =>
        textResult(value && value.item ? `已移入回收站：${itemLine(value.item, { hideTrash: true })}` : '删除失败'),
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `删除任务：${String((args && args.id) || '').slice(0, 40)}`,
      kind: 'write',
    }),
    async execute(args) {
      const result = mutate({ op: 'remove', id: args.id });
      return { ok: true, item: result.item };
    },
  },
];

/* ------------------------------------------------------------------- host */

/* --------------------------------------- dida (TickTick) import helpers */

const didaUploads = new Map(); // token -> { path, at }

/** Fast lookups first (env vars + home). Registry probing is done only as a
 *  fallback by didaRegistryPaths() — `reg query /s` can take seconds per call. */
function didaCandidatePaths() {
  const list = [];
  const appdata = process.env.APPDATA;
  const local = process.env.LOCALAPPDATA;
  const home = homedir();
  if (appdata) {
    list.push(path.join(appdata, 'Tick_Tick', 'TickTick.db'));
    list.push(path.join(appdata, 'Dida365', 'TickTick.db'));
  }
  if (local) {
    list.push(path.join(local, 'Tick_Tick', 'TickTick.db'));
    list.push(path.join(local, 'Dida365', 'TickTick.db'));
  }
  list.push(path.join(home, 'TickTick', 'TickTick.db'));
  list.push(path.join(home, 'Tick_Tick', 'TickTick.db'));
  return list;
}

let didaRegistryCache = null;

/** Slow fallback: ask the Uninstall registry where TickTick is installed.
 *  Only consulted when none of the fast paths had a database. */
function didaRegistryPaths() {
  if (process.platform !== 'win32') return [];
  if (didaRegistryCache) return didaRegistryCache;
  const list = [];
  const roots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  for (const rootKey of roots) {
    for (const needle of ['TickTick', '滴答清单', 'Dida365']) {
      let out = '';
      try {
        out = execFileSync('reg', ['query', rootKey, '/s', '/f', needle], { encoding: 'utf8', timeout: 1500, windowsHide: true });
      } catch (e) { out = ''; }
      if (!out) continue;
      const re = /InstallLocation\s+REG_\w+\s+([^\r\n]+)/g;
      let m;
      while ((m = re.exec(out))) {
        const loc = m[1].trim().replace(/^"|"$/g, '');
        if (!loc) continue;
        list.push(path.join(loc, 'TickTick.db'));
        list.push(path.join(loc, 'data', 'TickTick.db'));
        list.push(path.join(loc, 'resources', 'TickTick.db'));
      }
    }
  }
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const k = String(p).toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(p); }
  }
  didaRegistryCache = out;
  return out;
}

function didaInspect(dbPath) {
  const out = { path: dbPath, exists: false, tasks: 0, done: 0, undone: 0, error: null, mtime: null, size: null };
  try {
    const st = fs.statSync(dbPath);
    if (!st.isFile()) return out;
    out.exists = true;
    out.mtime = st.mtimeMs;
    out.size = st.size;
  } catch (e) { return out; }
  let src = null;
  try {
    src = new DatabaseSync(dbPath);
    try { src.exec('PRAGMA query_only = ON'); } catch (e) { /* ignore */ }
    const has = src.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='TaskModel'").get();
    if (!has) { out.error = 'no_taskmodel'; return out; }
    const rows = src.prepare('SELECT deleted, status FROM TaskModel').all();
    for (const r of rows) {
      if (Number(r.deleted || 0) !== 0) continue;
      const s = Number(r.status || 0);
      if (s === -1) continue;
      out.tasks += 1;
      if (s === 2) out.done += 1; else out.undone += 1;
    }
  } catch (e) {
    out.error = String((e && e.message) || e);
  } finally {
    try { if (src) src.close(); } catch (e) { /* ignore */ }
  }
  return out;
}

function didaCleanupUploads() {
  const now = Date.now();
  for (const [token, info] of didaUploads) {
    if (now - info.at > 15 * 60 * 1000) {
      try { fs.unlinkSync(info.path); } catch (e) { /* ignore */ }
      didaUploads.delete(token);
    }
  }
}

/** Add "how many are already imported / how many are new" so the preview can
 *  say「本次将新增 N 条」instead of only the source library's total. */
function didaAttachPlan(info) {
  if (!info || !info.exists || info.error) return info;
  try {
    const plan = didaBuildPlan(info.path, {});
    info.already = plan.skipped.already || 0;
    info.willImport = plan.items.length;
    const newDone = plan.items.filter(function (it) { return it.done; }).length;
    info.newDone = newDone;
    info.newUndone = plan.items.length - newDone;
  } catch (e) {
    info.already = 0;
    info.willImport = info.tasks || 0;
    info.newDone = info.done || 0;
    info.newUndone = info.undone || 0;
  }
  return info;
}

function didaScan(params) {
  const input = params || {};
  didaCleanupUploads();
  if (input.dataB64) {
    let buf;
    try { buf = Buffer.from(String(input.dataB64 || ''), 'base64'); } catch (e) { buf = Buffer.alloc(0); }
    if (!buf.length || buf.length > 200 * 1024 * 1024) throw new Error('文件太大或内容为空');
    if (buf.subarray(0, 15).toString('latin1') !== 'SQLite format 3') throw new Error('选中的不是 SQLite 数据库文件（需要 TickTick.db）');
    fs.mkdirSync(STORE_DIR, { recursive: true });
    const token = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const p = path.join(STORE_DIR, 'dida-upload-' + token + '.db');
    fs.writeFileSync(p, buf);
    didaUploads.set(token, { path: p, at: Date.now() });
    const info = didaAttachPlan(didaInspect(p));
    info.token = token;
    info.name = String(input.name || 'TickTick.db');
    info.uploaded = true;
    return { candidates: [info] };
  }
  let paths;
  let explicit = false;
  if (input.path) { paths = [String(input.path)]; explicit = true; } else { paths = didaCandidatePaths(); }
  const candidates = [];
  const seen = new Set();
  const consider = function (p) {
    const info = didaInspect(p);
    if (!info.exists) return;
    if (info.error === 'no_taskmodel' && !explicit) return;
    const k = String(p).toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    candidates.push(didaAttachPlan(info));
  };
  paths.forEach(consider);
  // Registry probing is slow (`reg query /s`): only run it when the fast paths found nothing.
  if (!explicit && !candidates.length) didaRegistryPaths().forEach(consider);
  return { candidates, explicit };
}

function didaParseTags(raw) {
  if (raw == null) return [];
  const s = String(raw).trim();
  if (!s) return [];
  let parsed = null;
  try { parsed = JSON.parse(s); } catch (e) { parsed = null; }
  if (Array.isArray(parsed)) {
    const out = [];
    for (const t of parsed) {
      const name = String(t == null ? '' : t).trim();
      if (name && out.indexOf(name) < 0) out.push(name);
    }
    return out;
  }
  if (typeof parsed === 'string') return parsed.trim() ? [parsed.trim()] : [];
  return s.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
}

function didaDatePart(v) {
  if (v == null) return '';
  const s = String(v).trim();
  if (!s || s === '0' || s === 'null') return '';
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (m) return m[1];
  if (/^\d{12,14}$/.test(s)) {
    const n = Number(s);
    const d = new Date(n);
    if (!Number.isNaN(d.getTime())) return dateKeyOf(d);
  }
  return '';
}

function didaDateTimeText(v) {
  if (v == null) return '';
  const s = String(v).trim();
  if (!s) return '';
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(s);
  if (m) return m[1] + 'T' + m[2];
  const m2 = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (m2) return m2[1] + 'T12:00:00';
  return '';
}

/** Read TickTick rows → calendar-lite item drafts. Pure read on the source DB. */
function didaBuildPlan(srcPath, params) {
  ensureDb();
  const input = params || {};
  const opts = { onlyDone: !!input.onlyDone, skipUndoneBefore: String(input.skipUndoneBefore || '') };
  const existing = new Set();
  for (const r of db.prepare("SELECT external_id FROM items WHERE source = 'dida' AND external_id IS NOT NULL AND external_id <> ''").all()) {
    existing.add(String(r.external_id));
  }
  const src = new DatabaseSync(srcPath);
  let rows;
  try {
    try { src.exec('PRAGMA query_only = ON'); } catch (e) { /* ignore */ }
    const cols = new Set(src.prepare('PRAGMA table_info(TaskModel)').all().map(function (r) { return r.name; }));
    if (!cols.size) throw new Error('这个数据库里没有 TaskModel 表（不像滴答桌面版数据库）');
    rows = src.prepare('SELECT * FROM TaskModel').all();
  } finally {
    try { src.close(); } catch (e) { /* ignore */ }
  }
  const today = todayKey();
  const skipped = { deleted: 0, abandoned: 0, empty_title: 0, already: 0, cutoff: 0 };
  const items = [];
  for (const row of rows) {
    if (Number(row.deleted || 0) !== 0) { skipped.deleted += 1; continue; }
    let status = 0;
    try { status = Number(row.status || 0); } catch (e) { status = 0; }
    if (status === -1) { skipped.abandoned += 1; continue; }
    const done = status === 2;
    let title = String(row.title || '').trim();
    const note = row.content == null ? '' : String(row.content);
    if (!title) {
      const first = (note.trim().split(/\r?\n/)[0] || '').trim();
      title = first ? first.slice(0, 200) : '';
    }
    if (!title) { skipped.empty_title += 1; continue; }
    const extId = String(row.id == null ? '' : row.id).trim();
    if (extId && existing.has(extId)) { skipped.already += 1; continue; }
    const date = didaDatePart(row.startDate) || didaDatePart(row.dueDate) || didaDatePart(row.createdTime) || today;
    if (opts.onlyDone && !done) { skipped.cutoff += 1; continue; }
    if (opts.skipUndoneBefore && !done && date < opts.skipUndoneBefore) { skipped.cutoff += 1; continue; }
    let doneAt = null;
    if (done) {
      doneAt = didaDateTimeText(row.completedTime) || (date + 'T12:00:00');
    }
    const createdText = didaDateTimeText(row.createdTime) || (today + 'T' + pad2(new Date().getHours()) + ':' + pad2(new Date().getMinutes()) + ':' + pad2(new Date().getSeconds()));
    items.push({
      externalId: extId || null,
      title: title.slice(0, 200),
      date: date,
      note: note,
      done: done,
      doneAt: doneAt,
      createdAt: createdText,
      tags: didaParseTags(row.tag),
    });
  }
  return { rows: rows.length, skipped: skipped, items: items };
}

function didaSummaryOf(plan) {
  const items = plan.items;
  const done = items.filter(function (it) { return it.done; }).length;
  const byYear = {};
  const tags = {};
  for (const it of items) {
    const y = it.date.slice(0, 4);
    byYear[y] = (byYear[y] || 0) + 1;
    for (const t of it.tags) tags[t] = (tags[t] || 0) + 1;
  }
  const tagSorted = {};
  for (const k of Object.keys(tags).sort(function (a, b) { return tags[b] - tags[a]; })) tagSorted[k] = tags[k];
  return {
    ticktickRows: plan.rows,
    skipped: plan.skipped,
    willImport: items.length,
    done: done,
    undone: items.length - done,
    byYear: byYear,
    tags: tagSorted,
    samples: items.slice(0, 8).map(function (it) { return { title: it.title, date: it.date, done: it.done, tags: it.tags }; }),
  };
}

function didaBackupFile() {
  fs.mkdirSync(path.join(STORE_DIR, 'backups'), { recursive: true });
  const stamp = todayKey().replace(/-/g, '') + '-' + pad2(new Date().getHours()) + pad2(new Date().getMinutes()) + pad2(new Date().getSeconds());
  const target = path.join(STORE_DIR, 'backups', 'calendar-lite.pre-dida-import-' + stamp + '.db');
  let finalPath = target;
  let n = 1;
  while (fs.existsSync(finalPath)) { finalPath = target.replace(/\.db$/, '-' + n + '.db'); n += 1; }
  // VACUUM INTO writes a consistent snapshot of the live database.
  db.exec("VACUUM INTO '" + finalPath.replace(/'/g, "''") + "'");
  return finalPath;
}

function didaImport(params) {
  ensureDb();
  const input = params || {};
  let srcPath = '';
  if (input.token) {
    didaCleanupUploads();
    const info = didaUploads.get(String(input.token));
    if (!info) throw new Error('上传的文件已过期，请重新选择');
    srcPath = info.path;
  } else if (input.path) {
    srcPath = String(input.path);
    if (!fs.existsSync(srcPath)) throw new Error('找不到滴答数据库：' + srcPath);
  } else {
    throw new Error('缺少要导入的滴答数据库');
  }
  const plan = didaBuildPlan(srcPath, input);
  const summary = didaSummaryOf(plan);
  if (!plan.items.length) {
    return Object.assign({ inserted: 0, backupPath: null }, summary);
  }
  const backupPath = didaBackupFile();
  let nextSort = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM tags').get() || {}).m;
  nextSort = Number(nextSort == null ? -1 : nextSort) + 1;
  const tagSet = new Set(db.prepare('SELECT name FROM tags').all().map(function (r) { return r.name; }));
  const insertItem = db.prepare(
    "INSERT INTO items (id, title, date, time, note, done, done_at, deleted, sort_order, created_at, source, external_id) VALUES (?, ?, ?, '', ?, ?, ?, 0, 0, ?, 'dida', ?)",
  );
  const insertTag = db.prepare('INSERT OR IGNORE INTO tags (name, sort_order) VALUES (?, ?)');
  const linkTag = db.prepare('INSERT OR IGNORE INTO item_tags (item_id, tag_name) VALUES (?, ?)');
  let inserted = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const it of plan.items) {
      if (it.externalId) {
        const exists = db.prepare("SELECT 1 AS x FROM items WHERE source = 'dida' AND external_id = ? LIMIT 1").get(it.externalId);
        if (exists) { summary.skipped.already += 1; summary.willImport -= 1; continue; }
      }
      const id = newId();
      insertItem.run(id, it.title, it.date, it.note, it.done ? 1 : 0, it.doneAt, it.createdAt, it.externalId);
      for (const t of it.tags) {
        if (!tagSet.has(t)) { insertTag.run(t, nextSort); tagSet.add(t); nextSort += 1; }
        linkTag.run(id, t);
      }
      inserted += 1;
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (e2) { /* ignore */ }
    throw e;
  }
  if (input.token) {
    try { fs.unlinkSync(srcPath); } catch (e) { /* ignore */ }
    didaUploads.delete(String(input.token));
  }
  return Object.assign({ inserted: inserted, backupPath: backupPath }, summary);
}

/** Internal surface used by tests/*.mjs; not part of the plugin contract. */
export const __internals = { summaryTasks, summaryRangeFor, dateKeyOf, didaScan, didaImport, didaCandidatePaths };

export const inject = ['webServer', 'tools'];

export function apply(ctx) {
  const webServer = ctx.get('webServer');
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn('[calendar-lite] webServer unavailable, routes not registered');
    return;
  }

  // DSH 0.3 reworked the tool registry (composable Native/PTC registry) and moved
  // several client-facing APIs. Probe instead of assuming: a shape change then shows
  // up as one diagnostic line instead of a silent no-op.
  try {
    const toolsSvc = ctx.get('tools');
    console.info(
      '[calendar-lite] compat probe: webServer='
        + (typeof webServer.register === 'function' ? 'ok' : 'missing')
        + ' tools=' + (toolsSvc && typeof toolsSvc.register === 'function' ? 'ok' : 'missing')
        + ' db=' + DB_FILE,
    );
  } catch (error) {
    console.warn('[calendar-lite] compat probe failed:', error && error.message);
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
        auth: 'required',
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
        auth: 'required',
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
        auth: 'required',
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
        auth: 'required',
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
        auth: 'required',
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

  // The in-app summary view reads the very same calculation the agent tool uses,
  // so a number shown on screen can never disagree with what the agent reports.
  ctx.effect(
    () =>
      webServer.register({
        kind: 'exact',
        auth: 'required',
        path: ROUTE_SUMMARY,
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
            sendJson(res, 200, { ok: true, ...summaryTasks(payload) });
          } catch (error) {
            sendJson(res, 400, { ok: false, error: String((error && error.message) || error) });
          }
        },
      }),
    'calendar-lite summary route',
  );

  // In-app TickTick/Dida migration: scan finds candidate TickTick.db files and
  // previews counts without touching anything; import backs the calendar DB up
  // and writes in one transaction. Host does it all — no agent, no terminal.
  ctx.effect(
    () =>
      webServer.register({
        kind: 'exact',
        auth: 'required',
        path: ROUTE_DIDA_SCAN,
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
            const text = await readBody(req, 200 * 1024 * 1024);
            const payload = text ? JSON.parse(text) : {};
            sendJson(res, 200, Object.assign({ ok: true }, didaScan(payload)));
          } catch (error) {
            sendJson(res, 400, { ok: false, error: String((error && error.message) || error) });
          }
        },
      }),
    'calendar-lite dida scan route',
  );

  ctx.effect(
    () =>
      webServer.register({
        kind: 'exact',
        auth: 'required',
        path: ROUTE_DIDA_IMPORT,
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
            const result = didaImport(payload);
            sendJson(res, 200, Object.assign({ ok: true }, result));
          } catch (error) {
            sendJson(res, 400, { ok: false, error: String((error && error.message) || error) });
          }
        },
      }),
    'calendar-lite dida import route',
  );
}
