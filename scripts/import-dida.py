#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从滴答清单（TickTick / Dida365）桌面版本地库导入任务到 dsh-calendar-lite。

给「用户的 agent」照着用的脚本（步骤见 docs/migrate-from-ticktick.md）：

    python scripts/import-dida.py                # 预览（dry-run），不写任何东西
    python scripts/import-dida.py --apply        # 先在线备份 calendar-lite.db，再写入
    python scripts/import-dida.py --apply --json # 机器可读的结果摘要

- 对 TickTick.db 只读（sqlite `mode=ro`）；不联网；不上传任何数据。
- 只写 calendar-lite.db；写前会用 SQLite 在线备份 API 生成一份备份。
- 幂等：以 source='dida' + external_id（滴答任务 id）去重，重复运行只导没导过的。
- `--apply` 前必须完全退出 DSH：宿主进程持有自己的数据库连接，
  运行中从外部写会被覆盖/冲突。Windows 上脚本会自动检查并在 DSH 仍在运行时拒绝
  （除非显式 --force）。

退出码：0 成功；2 拒绝执行（DSH 在运行 / 源库或目标库找不到 / 库结构不对）。
"""
import sys as _sys
try:
    _sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    _sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

import argparse
import datetime as dt
import json
import os
import random
import sqlite3
import string
import subprocess
import time


# ---------------------------------------------------------------- defaults

def default_ticktick_db():
    appdata = os.environ.get('APPDATA')
    if appdata:
        return os.path.join(appdata, 'Tick_Tick', 'TickTick.db')
    return os.path.join(os.path.expanduser('~'), '.local', 'share', 'Tick_Tick', 'TickTick.db')


def default_calendar_db():
    home = os.environ.get('DSH_HOME') or os.path.join(os.path.expanduser('~'), '.dsh')
    return os.path.join(home, 'storages', 'calendar-lite', 'calendar-lite.db')


def ro_uri(path):
    p = os.path.abspath(path).replace('\\', '/')
    if not p.startswith('/'):
        p = '/' + p
    return 'file:%s?mode=ro' % p


def now_text():
    return dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')


# ---------------------------------------------------------------- parsing

def parse_local_ts(value):
    """把滴答里的时间字段解析成本地墙上时间；拿不准就返回 None。"""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        n = float(value)
        if n <= 0:
            return None
        if n > 1e11:  # milliseconds
            n /= 1000.0
        try:
            return dt.datetime.fromtimestamp(n).replace(microsecond=0)
        except Exception:
            return None
    s = str(value).strip()
    if not s or s in ('0', 'null', 'None'):
        return None
    s2 = s.replace('T', ' ')
    for width, fmt in ((19, '%Y-%m-%d %H:%M:%S'), (10, '%Y-%m-%d')):
        try:
            return dt.datetime.strptime(s2[:width], fmt)
        except ValueError:
            pass
    try:
        d = dt.datetime.fromisoformat(s.replace('Z', '+00:00'))
        if d.tzinfo is not None:
            d = d.astimezone().replace(tzinfo=None)
        return d.replace(microsecond=0)
    except Exception:
        return None


def date_key_of(ts_value, fallback):
    d = parse_local_ts(ts_value)
    return d.strftime('%Y-%m-%d') if d else fallback


def parse_tags(raw):
    if raw is None:
        return []
    s = str(raw).strip()
    if not s:
        return []
    try:
        parsed = json.loads(s)
    except Exception:
        parsed = None
    if isinstance(parsed, list):
        out = []
        for t in parsed:
            name = str(t).strip()
            if name and name not in out:
                out.append(name)
        return out
    if isinstance(parsed, str):
        return [parsed.strip()] if parsed.strip() else []
    # 兜底：按逗号拆
    return [t.strip() for t in s.split(',') if t.strip()]


# ---------------------------------------------------------------- read

def read_ticktick(path):
    con = sqlite3.connect(ro_uri(path), uri=True)
    con.row_factory = sqlite3.Row
    cols = set(r[1] for r in con.execute('PRAGMA table_info(TaskModel)'))
    if not cols:
        con.close()
        raise RuntimeError('TickTick.db 里没有 TaskModel 表（不像滴答桌面版数据库）')
    rows = con.execute('SELECT * FROM TaskModel').fetchall()
    con.close()
    return cols, rows


def read_existing_external_ids(cal_path):
    con = sqlite3.connect(cal_path, timeout=10)
    try:
        cur = con.execute("SELECT external_id FROM items WHERE source='dida' AND external_id IS NOT NULL AND external_id <> ''")
        return set(str(r[0]) for r in cur.fetchall())
    finally:
        con.close()


# ---------------------------------------------------------------- plan

def build_plan(rows, existing, args, today):
    items = []
    skipped = {'deleted': 0, 'abandoned': 0, 'empty_title': 0, 'already': 0, 'cutoff': 0}
    for row in rows:
        def get(name, default=None):
            return row[name] if name in row.keys() else default

        if int(get('deleted', 0) or 0) != 0:
            skipped['deleted'] += 1
            continue
        status = get('status', 0)
        try:
            status = int(status or 0)
        except Exception:
            status = 0
        if status == -1:
            skipped['abandoned'] += 1
            continue
        done = status == 2

        title = (get('title') or '').strip()
        note = get('content') or ''
        if not title:
            first = (note.strip().splitlines() or [''])[0].strip()
            title = first[:200] if first else ''
        if not title:
            skipped['empty_title'] += 1
            continue

        ext_id = str(get('id') or '').strip()
        if ext_id and ext_id in existing:
            skipped['already'] += 1
            continue

        date = date_key_of(get('startDate'), None) or date_key_of(get('dueDate'), None) \
            or date_key_of(get('createdTime'), None) or today

        if args.only_done and not done:
            skipped['cutoff'] += 1
            continue
        if args.skip_undone_before and not done and date < args.skip_undone_before:
            skipped['cutoff'] += 1
            continue

        if done:
            done_ts = parse_local_ts(get('completedTime'))
            done_at = done_ts.strftime('%Y-%m-%dT%H:%M:%S') if done_ts else date + 'T12:00:00'
        else:
            done_at = None
        created_ts = parse_local_ts(get('createdTime'))
        created_at = created_ts.strftime('%Y-%m-%dT%H:%M:%S') if created_ts else dt.datetime.now().strftime('%Y-%m-%dT%H:%M:%S')

        items.append({
            'external_id': ext_id or None,
            'title': title[:200],
            'date': date,
            'note': note,
            'done': done,
            'done_at': done_at,
            'created_at': created_at,
            'tags': parse_tags(get('tag')),
        })
    return items, skipped


def summarize(items, skipped, rows_total):
    done = sum(1 for it in items if it['done'])
    by_year = {}
    tag_counts = {}
    for it in items:
        y = it['date'][:4]
        by_year[y] = by_year.get(y, 0) + 1
        for t in it['tags']:
            tag_counts[t] = tag_counts.get(t, 0) + 1
    return {
        'ticktickRows': rows_total,
        'skipped': skipped,
        'willImport': len(items),
        'done': done,
        'undone': len(items) - done,
        'byYear': dict(sorted(by_year.items())),
        'tags': dict(sorted(tag_counts.items(), key=lambda kv: -kv[1])),
        'samples': [{'title': it['title'], 'date': it['date'], 'done': it['done'], 'tags': it['tags']} for it in items[:8]],
    }


def print_summary(s, dry_run, tt_path, cal_path):
    print('=== 滴答清单 -> dsh-calendar-lite 迁移%s ===' % ('预览（未写入）' if dry_run else '结果'))
    print('来源库 : %s' % tt_path)
    print('目标库 : %s' % cal_path)
    print('滴答 TaskModel 行数: %(ticktickRows)d' % s)
    sk = s['skipped']
    print('跳过: 已删除 %d / 已放弃(status=-1) %d / 空标题 %d / 已导入过 %d / 按选项裁剪 %d' % (
        sk.get('deleted', 0), sk.get('abandoned', 0), sk.get('empty_title', 0), sk.get('already', 0), sk.get('cutoff', 0)))
    print('%s: %d 条（已完成 %d / 未完成 %d）' % ('本次将导入' if dry_run else '本次已导入', s['willImport'], s['done'], s['undone']))
    print('按年份:', '  '.join('%s:%d' % (k, v) for k, v in s['byYear'].items()) or '(无)')
    print('标签分布:', '  '.join('%s×%d' % (k, v) for k, v in s['tags'].items()) or '(无)')
    if s['samples']:
        print('示例:')
        for it in s['samples']:
            print('  - [%s] %s%s %s' % ('✓' if it['done'] else '○', it['date'], '  ' + it['title'][:48], ('#' + ' #'.join(it['tags'])) if it['tags'] else ''))


# ---------------------------------------------------------------- write

def make_id():
    base = 'c' + _b36(int(time.time() * 1000))
    tail = ''.join(random.choice(_ALNUM) for _ in range(5))
    return base + tail


_ALNUM = string.ascii_lowercase + string.digits


def _b36(n):
    if n == 0:
        return '0'
    out = ''
    while n:
        n, r = divmod(n, 36)
        out = _ALNUM[r] + out
    return out


def dsh_running():
    if os.name != 'nt':
        return False
    # DIDA_TEST_PROCESS lets tests substitute another process name for the DSH
    # check; normal runs always watch DeepSeek Harness.exe.
    proc = os.environ.get('DIDA_TEST_PROCESS') or 'DeepSeek Harness.exe'
    try:
        out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq ' + proc, '/FO', 'CSV', '/NH'],
                             capture_output=True, text=True, timeout=10)
        return proc.lower() in (out.stdout or '').lower()
    except Exception:
        return False


def backup_calendar(cal_path):
    bdir = os.path.join(os.path.dirname(cal_path), 'backups')
    os.makedirs(bdir, exist_ok=True)
    stamp = dt.datetime.now().strftime('%Y%m%d-%H%M%S')
    dst_path = os.path.join(bdir, 'calendar-lite.pre-dida-import-%s.db' % stamp)
    src = sqlite3.connect(cal_path)
    dst = sqlite3.connect(dst_path)
    with dst:
        src.backup(dst)
    src.close()
    dst.close()
    chk = sqlite3.connect(ro_uri(dst_path), uri=True)
    ok = chk.execute('PRAGMA integrity_check').fetchone()[0]
    chk.close()
    if ok != 'ok':
        raise RuntimeError('备份校验失败: %s' % ok)
    return dst_path


def apply_import(cal_path, items):
    con = sqlite3.connect(cal_path, timeout=15)
    try:
        cols = set(r[1] for r in con.execute('PRAGMA table_info(items)'))
        for needed in ('id', 'title', 'date', 'note', 'done', 'done_at', 'deleted', 'sort_order', 'created_at', 'source', 'external_id'):
            if needed not in cols:
                raise RuntimeError('calendar-lite.db 的 items 表缺少列 %s（版本不匹配？）' % needed)
        existing = set(str(r[0]) for r in con.execute("SELECT external_id FROM items WHERE source='dida' AND external_id IS NOT NULL AND external_id <> ''"))
        tag_rows = set(r[0] for r in con.execute('SELECT name FROM tags'))
        next_sort = (con.execute('SELECT COALESCE(MAX(sort_order), -1) FROM tags').fetchone()[0] or -1) + 1
        inserted = 0
        skipped = 0
        now = now_text()
        with con:
            for it in items:
                if it['external_id'] and it['external_id'] in existing:
                    skipped += 1
                    continue
                iid = make_id()
                con.execute(
                    'INSERT INTO items (id, title, date, time, note, done, done_at, deleted, sort_order, created_at, source, external_id) VALUES (?,?,?,?,?,?,?,0,0,?,?,?)',
                    (iid, it['title'], it['date'], '', it['note'], 1 if it['done'] else 0, it['done_at'], it['created_at'], 'dida', it['external_id']))
                for t in it['tags']:
                    if t not in tag_rows:
                        con.execute('INSERT OR IGNORE INTO tags (name, sort_order) VALUES (?, ?)', (t, next_sort))
                        tag_rows.add(t)
                        next_sort += 1
                    con.execute('INSERT OR IGNORE INTO item_tags (item_id, tag_name) VALUES (?, ?)', (iid, t))
                inserted += 1
        return inserted, skipped
    finally:
        con.close()


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description='从滴答清单桌面版 TickTick.db 导入任务到 dsh-calendar-lite（默认只预览）')
    ap.add_argument('--ticktick-db', default=default_ticktick_db(), help='滴答数据库路径（默认 %%APPDATA%%\\Tick_Tick\\TickTick.db）')
    ap.add_argument('--calendar-db', default=default_calendar_db(), help='calendar-lite.db 路径（默认 <DSH_HOME>\\storages\\calendar-lite\\calendar-lite.db）')
    ap.add_argument('--apply', action='store_true', help='真正写入（不加则只是预览 dry-run）')
    ap.add_argument('--dry-run', action='store_true', help='预览（默认行为）')
    ap.add_argument('--json', action='store_true', help='输出 JSON 摘要（给 agent 读）')
    ap.add_argument('--only-done', action='store_true', help='只导入已完成任务')
    ap.add_argument('--skip-undone-before', default='', metavar='YYYY-MM-DD', help='未完成任务若日期早于此日则跳过')
    ap.add_argument('--force', action='store_true', help='允许在 DSH 运行时直接写入（SQLite WAL 多连接并发是安全的；推荐用法：DSH 退出时会连带结束它启动的子进程，等待器不可靠）')
    ap.add_argument('--wait-for-shutdown', action='store_true', help='（旧方案，不推荐：DSH 退出时会结束它启动的子进程，等待器可能被一起关掉）配合 --apply：若 DSH 仍在运行，先等待它退出')
    ap.add_argument('--pause-at-end', action='store_true', help='结束时停住等按任意键（独立窗口里给用户看结果用；--json 时不生效）')
    args = ap.parse_args()

    def pause_if_needed():
        if args.pause_at_end and not args.json:
            try:
                input('按回车键关闭本窗口...')
            except Exception:
                pass

    tt_path = args.ticktick_db
    cal_path = args.calendar_db
    if not os.path.isfile(tt_path):
        msg = '找不到滴答数据库: %s（滴答桌面版需登录过；可用 --ticktick-db 指定）' % tt_path
        if args.json:
            print(json.dumps({'ok': False, 'error': 'ticktick_db_missing', 'message': msg}, ensure_ascii=False))
        else:
            print('[错误] ' + msg, file=_sys.stderr)
        return 2
    if not os.path.isfile(cal_path):
        msg = '找不到 calendar-lite.db: %s（请先安装 dsh-calendar-lite 并在 DSH 里打开一次日历，然后退出 DSH 再运行）' % cal_path
        if args.json:
            print(json.dumps({'ok': False, 'error': 'calendar_db_missing', 'message': msg}, ensure_ascii=False))
        else:
            print('[错误] ' + msg, file=_sys.stderr)
        return 2
    if args.skip_undone_before:
        try:
            dt.datetime.strptime(args.skip_undone_before, '%Y-%m-%d')
        except ValueError:
            print('[错误] --skip-undone-before 需要 YYYY-MM-DD', file=_sys.stderr)
            return 2

    try:
        cols, rows = read_ticktick(tt_path)
    except Exception as e:
        msg = '读取滴答数据库失败: %s' % e
        if args.json:
            print(json.dumps({'ok': False, 'error': 'ticktick_read_failed', 'message': msg}, ensure_ascii=False))
        else:
            print('[错误] ' + msg, file=_sys.stderr)
        return 2

    today = dt.datetime.now().strftime('%Y-%m-%d')
    existing = read_existing_external_ids(cal_path)
    items, skipped = build_plan(rows, existing, args, today)
    summary = summarize(items, skipped, len(rows))
    dry_run = not args.apply

    if dry_run:
        if args.json:
            out = dict(summary)
            out.update({'ok': True, 'mode': 'dry-run', 'ticktickDb': tt_path, 'calendarDb': cal_path})
            print(json.dumps(out, ensure_ascii=False, indent=2))
        else:
            print_summary(summary, True, tt_path, cal_path)
            print('\n（这是预览，没有写入任何东西。确认无误后：完全退出 DSH，再运行 python scripts/import-dida.py --apply）')
        return 0

    if dsh_running() and not args.force and args.wait_for_shutdown:
        if not args.json:
            print('=' * 60)
            print('【已就绪】现在请完全退出 DSH：')
            print('  - 关掉主窗口不算，托盘图标也要退出；')
            print('  - 确认任务管理器里没有 DeepSeek Harness.exe ；')
            print('退出后本窗口会自动完成导入（请先不要关闭本窗口）。')
            print('=' * 60, flush=True)
        deadline = time.time() + 4 * 3600
        while dsh_running() and time.time() < deadline:
            time.sleep(2)
        if not args.json:
            print('检测到 DSH 已退出，开始导入…', flush=True)

    if dsh_running() and not args.force:
        msg = 'DSH 正在运行：推荐直接加 --force 在运行时写入（SQLite WAL 多连接并发安全，写完刷新页面/重开 DSH 即可看到）；或先完全退出 DSH 再运行 --apply。'
        if args.json:
            print(json.dumps({'ok': False, 'error': 'dsh_running', 'message': msg}, ensure_ascii=False))
        else:
            print('[拒绝] ' + msg, file=_sys.stderr)
        pause_if_needed()
        return 2

    try:
        backup_path = backup_calendar(cal_path)
        inserted, skipped_now = apply_import(cal_path, items)
    except Exception as e:
        msg = '写入失败: %s' % e
        if args.json:
            print(json.dumps({'ok': False, 'error': 'apply_failed', 'message': msg}, ensure_ascii=False))
        else:
            print('[错误] ' + msg, file=_sys.stderr)
        return 2

    if args.json:
        out = dict(summary)
        out.update({'ok': True, 'mode': 'apply', 'inserted': inserted, 'skippedConcurrent': skipped_now, 'backup': backup_path})
        print(json.dumps(out, ensure_ascii=False, indent=2))
    else:
        print_summary(summary, False, tt_path, cal_path)
        print('\n已写入 %d 条；备份: %s' % (inserted, backup_path))
        print('现在可以重新打开 DSH，在日历里查看；回滚方法见 docs/migrate-from-ticktick.md')
    pause_if_needed()
    return 0


if __name__ == '__main__':
    _sys.exit(main())
