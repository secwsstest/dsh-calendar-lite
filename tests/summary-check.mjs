/**
 * Regression guard for calendar_summary's counting rules.
 *
 * Rules under test:
 *  - a completed row counts by the LOCAL DATE of doneAt (last week's task ticked
 *    today belongs to this week);
 *  - an unfinished row counts by its own date;
 *  - recycle-bin rows never count;
 *  - tag/status filters and custom windows behave as documented.
 *
 * Runs against a throwaway DSH_HOME; never touches the real database.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const home = mkdtempSync(path.join(tmpdir(), 'calendar-lite-summary-'))
process.env.DSH_HOME = home

const mod = await import('../index.js')
const { summaryTasks, summaryRangeFor, dateKeyOf } = mod.__internals

/* ---------------------------------------------------------------- fixtures */

function pad2(value) {
  return value < 10 ? '0' + value : String(value)
}

function key(date) {
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate())
}

function shift(days) {
  const now = new Date()
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0)
  date.setDate(date.getDate() + days)
  return date
}

function isoAt(date, hour) {
  return key(date) + 'T' + pad2(hour) + ':00:00+08:00'
}

// Force schema creation (and seed tags) before inserting fixtures.
summaryTasks({ range: 'thisWeek' })

// "Next week" must be derived from the computed window, not from a fixed +N days:
// on Monday..Wednesday a +4 offset still lands inside the current week.
const weekWindow = summaryRangeFor('thisWeek', '', '', 'mon')
const nextWeekDate = (() => {
  const date = new Date(weekWindow.toKey + 'T12:00:00')
  date.setDate(date.getDate() + 1)
  return key(date)
})()

const db = new DatabaseSync(path.join(home, 'storages', 'calendar-lite', 'calendar-lite.db'))
db.exec('PRAGMA journal_mode = WAL')

const insert = db.prepare(
  `INSERT INTO items (id, title, date, time, note, done, done_at, deleted, deleted_at, sort_order, created_at, source, external_id)
   VALUES (?, ?, ?, '', '', ?, ?, ?, NULL, ?, ?, 'test', NULL)`,
)

const rows = [
  ['t1', '上周日期本周完成', key(shift(-9)), 1, isoAt(shift(0), 9), 0], // counts as done this week
  ['t2', '本周日期本周完成', key(shift(0)), 1, isoAt(shift(0), 10), 0],
  ['t3', '上周完成', key(shift(-10)), 1, isoAt(shift(-8), 10), 0], // outside this week
  ['t4', '本周未完成', key(shift(0)), 0, null, 0],
  ['t5', '下周未完成', nextWeekDate, 0, null, 0],
  ['t6', '本周已进回收站', key(shift(0)), 0, null, 1],
  ['t7', '本周完成但移入回收站', key(shift(0)), 1, isoAt(shift(0), 11), 1],
]

for (const [id, title, date, done, doneAt, deleted] of rows) {
  insert.run(id, title, date, done, doneAt, deleted, 0, Date.now())
}

const tag = db.prepare('INSERT INTO item_tags (item_id, tag_name) VALUES (?, ?)')
tag.run('t1', '公司项目')
tag.run('t4', '个人')

db.close()

/* ------------------------------------------------------------------ checks */

const week = summaryTasks({ range: 'thisWeek' })
assert.equal(week.doneCount, 2, 'two done rows land in this week (by doneAt local date)')
assert.deepEqual(
  week.doneItems.map((item) => item.id).sort(),
  ['t1', 't2'],
  'recycle-bin rows must not count, and last week completions stay out',
)
assert.equal(week.undoneCount, 1, 'unfinished rows count by their own date (t4 only; t5 sits in next week)')
assert.ok(week.undoneItems.every((item) => item.date >= week.from && item.date <= week.to))
assert.ok(week.rangeLabel.startsWith('本周'), 'label names the window')
assert.ok(
  week.doneItems.every((item) => /^\d{4}-\d{2}-\d{2}$/.test(String(item.doneDate))),
  'rows carry a local doneDate instead of relying on ISO slicing',
)

const doneOnly = summaryTasks({ range: 'thisWeek', status: 'done' })
assert.equal(doneOnly.undoneCount, 0)
assert.equal(doneOnly.doneCount, 2)

const undoneOnly = summaryTasks({ range: 'thisWeek', status: 'undone' })
assert.equal(undoneOnly.doneCount, 0)
assert.equal(undoneOnly.undoneCount, 1)

const tagged = summaryTasks({ range: 'thisWeek', tagMode: 'some', tags: ['公司项目'] })
assert.deepEqual(tagged.doneItems.map((item) => item.id), ['t1'], 'tag filter keeps only matching rows')

const hasTag = summaryTasks({ range: 'thisWeek', tagMode: 'has' })
assert.equal(hasTag.doneCount + hasTag.undoneCount, 2, 'has-tag keeps t1 (done) and t4 (undone)')

const noTag = summaryTasks({ range: 'thisWeek', tagMode: 'none' })
assert.ok(noTag.doneItems.every((item) => item.id !== 't1'))

const custom = summaryTasks({ range: 'custom', from: key(shift(-11)), to: key(shift(-8)) })
assert.deepEqual(custom.doneItems.map((item) => item.id), ['t3'], 'custom window matches doneAt local date')

const swapped = summaryTasks({ range: 'custom', from: key(shift(0)), to: key(shift(-11)) })
assert.ok(swapped.from <= swapped.to, 'reversed custom bounds are normalised')

const lastWeek = summaryTasks({ range: 'lastWeek' })
assert.ok(lastWeek.doneItems.every((item) => item.id !== 't2'), 'this week completion stays out of last week')

/* ------------------------------------------------------- range arithmetic */

const monday = summaryRangeFor('thisWeek', '', '', 'mon')
const sunday = summaryRangeFor('thisWeek', '', '', 'sun')
assert.equal(new Date(monday.fromKey + 'T12:00:00').getDay(), 1, 'mon week start begins on Monday')
assert.equal(new Date(sunday.fromKey + 'T12:00:00').getDay(), 0, 'sun week start begins on Sunday')
assert.equal(dateKeyOf(isoAt(shift(0), 9)), key(shift(0)), 'ISO timestamps map to local dates')

// The plugin keeps its own connection open, so the temp dir may stay locked on
// Windows; leaving it to the OS temp cleanup is fine for a test run.
try {
  rmSync(home, { recursive: true, force: true })
} catch {
  /* ignore */
}
console.log('summary-check: all assertions passed')
