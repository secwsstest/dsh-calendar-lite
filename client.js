/**
 * dsh-calendar-lite — browser half.
 *
 * Registers:
 *  - sidebar.panellist / calendar-lite — sidebar icon
 *  - main / calendar-lite              — the board
 *
 * Layout follows the Dida-style month view: continuous multi-month canvas,
 * sticky weekday bar, snap-to-row scrolling, month label floating while
 * scrolling, click-empty-cell to add, click-task to open the detail panel.
 */
(function () {
  'use strict';

  var h = null;
  var useState = null;
  var useEffect = null;
  var useLayoutEffect = null;
  var useMemo = null;
  var useRef = null;

  const API = '/calendar-lite';
  const ROW_H = 96;
  const WEEK_H = 40;
  const MONTH_SPAN = 6; // months rendered before / after the current one

  const BLUE = '#2D6BE4';
  const RED = '#E5484D';
  const INK = '#2D3036';
  const SUB = '#8A9099';
  const LINE = '#EDEFF2';
  const WEEKENDS = ['周六', '周日'];
  const WEEK_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  function weekBarLabels(weekStart) {
    return weekStart === 0 ? [WEEK_NAMES[6]].concat(WEEK_NAMES.slice(0, 6)) : WEEK_NAMES;
  }

  const SEED_TAGS = [
    '工作', '个人', '学习', '生活', '重要',
    '一般', '待办', '回顾', '其他',
  ];

  /* ---------------------------------------------------------------- dates */

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function dateKey(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function parseKey(key) {
    const parts = String(key || '').split('-');
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function addDays(date, count) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
  }

  function isoDay(date) {
    const week = date.getDay();
    return week === 0 ? 7 : week;
  }

  /** Offset of a date from the start of its week (0 = weekStart day). */
  function weekdayOffset(date, weekStart) {
    return (date.getDay() - weekStart + 7) % 7;
  }

  /** Whole weeks covering one month, honouring the configured week start. */
  function monthWeeksOf(year, month, weekStart) {
    const first = new Date(year, month, 1);
    const last = new Date(year, month + 1, 0);
    const start = addDays(first, -weekdayOffset(first, weekStart));
    const end = addDays(last, 6 - weekdayOffset(last, weekStart));
    const weeks = [];
    for (let cursor = new Date(start); cursor <= end; cursor = addDays(cursor, 7)) {
      const week = [];
      for (let i = 0; i < 7; i += 1) week.push(addDays(cursor, i));
      weeks.push(week);
    }
    return weeks;
  }

  /** A week belongs to the month of any 1st it contains, else to its first day's month. */
  function ownerOf(week) {
    for (const day of week) {
      if (day.getDate() === 1) return { year: day.getFullYear(), month: day.getMonth() };
    }
    return { year: week[0].getFullYear(), month: week[0].getMonth() };
  }

  /**
   * Consecutive weeks grouped into month sections between two months (inclusive).
   * Every week appears once: a week shared by two months belongs to the month
   * whose 1st it contains.
   */
  function buildSections(fromMonth, toMonth, weekStart) {
    const firstDay = new Date(fromMonth.getFullYear(), fromMonth.getMonth(), 1);
    const lastDay = new Date(toMonth.getFullYear(), toMonth.getMonth() + 1, 0);
    const start = addDays(firstDay, -weekdayOffset(firstDay, weekStart));
    const end = addDays(lastDay, 6 - weekdayOffset(lastDay, weekStart));

    const sections = [];
    for (let cursor = new Date(start); cursor <= end; cursor = addDays(cursor, 7)) {
      const week = [];
      for (let i = 0; i < 7; i += 1) week.push(addDays(cursor, i));
      const owner = ownerOf(week);
      const tail = sections[sections.length - 1];
      if (tail && tail.year === owner.year && tail.month === owner.month) {
        tail.weeks.push(week);
      } else {
        sections.push({ year: owner.year, month: owner.month, weeks: [week] });
      }
    }
    return sections;
  }

  /* Lunar day number (1900-2100 table) — Intl returns Arabic digits here. */
  const LUNAR_INFO = [
    0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2,
    0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977,
    0x04970, 0x0a4b0, 0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970,
    0x06566, 0x0d4a0, 0x0ea50, 0x06e95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950,
    0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557,
    0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5b0, 0x14573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0,
    0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0,
    0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b5a0, 0x195a6,
    0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46, 0x0ab60, 0x09570,
    0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096d5, 0x092e0,
    0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5,
    0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930,
    0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530,
    0x05aa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45,
    0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0,
    0x14b63, 0x09370, 0x049f8, 0x04970, 0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0,
    0x0a2e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0, 0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4,
    0x052d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50, 0x055a0, 0x0aba4, 0x0a5b0, 0x052b0,
    0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60, 0x0a570, 0x054e4, 0x0d160,
    0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a2d0, 0x0d150, 0x0f252,
    0x0d520,
  ];
  const LUNAR_NAMES = ['', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
    '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
    '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];

  function lunarLeapMonth(year) {
    return LUNAR_INFO[year - 1900] & 0xf;
  }

  function lunarLeapDays(year) {
    return lunarLeapMonth(year) ? ((LUNAR_INFO[year - 1900] & 0x10000) ? 30 : 29) : 0;
  }

  function lunarMonthDays(year, month) {
    return (LUNAR_INFO[year - 1900] & (0x10000 >> month)) ? 30 : 29;
  }

  function lunarYearDays(year) {
    let sum = 348;
    for (let i = 0x8000; i > 0x8; i >>= 1) sum += (LUNAR_INFO[year - 1900] & i) ? 1 : 0;
    return sum + lunarLeapDays(year);
  }

  function lunarDayNumber(date) {
    let offset = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(1900, 0, 31)) / 86400000);
    let year = 1900;
    while (year < 2101 && offset >= lunarYearDays(year)) {
      offset -= lunarYearDays(year);
      year += 1;
    }
    const leap = lunarLeapMonth(year);
    let month = 1;
    let isLeap = false;
    let guard = 0;
    while (guard < 30) {
      guard += 1;
      const days = isLeap ? lunarLeapDays(year) : lunarMonthDays(year, month);
      if (offset < days) break;
      offset -= days;
      if (!isLeap && leap === month) {
        isLeap = true;
      } else {
        isLeap = false;
        month += 1;
      }
    }
    return offset + 1;
  }

  function lunarText(date) {
    const day = lunarDayNumber(date);
    return LUNAR_NAMES[day] || String(day);
  }

  /** Lunar month/day for a solar date (used by the folk-festival lookup). */
  function lunarMonthDay(date) {
    let offset = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(1900, 0, 31)) / 86400000);
    let year = 1900;
    while (year < 2101 && offset >= lunarYearDays(year)) {
      offset -= lunarYearDays(year);
      year += 1;
    }
    const leap = lunarLeapMonth(year);
    let month = 1;
    let isLeap = false;
    let guard = 0;
    while (guard < 30) {
      guard += 1;
      const days = isLeap ? lunarLeapDays(year) : lunarMonthDays(year, month);
      if (offset < days) break;
      offset -= days;
      if (!isLeap && leap === month) {
        isLeap = true;
      } else {
        isLeap = false;
        month += 1;
      }
    }
    return { month: month, day: offset + 1, leap: isLeap };
  }

  /** Folk festivals that do not appear in the statutory holiday feed. */
  const FOLK_FESTIVALS = {
    '1-15': '元宵节',
    '7-7': '七夕节',
    '9-9': '重阳节',
    '12-8': '腊八节',
  };

  /* UI state that should survive leaving the panel and coming back. */
  const UI_KEY = 'dsh-calendar-lite.ui.v1';

  const DEFAULT_SETTINGS = {
    weekStart: 1,        // 1 = Monday, 0 = Sunday
    lunar: true,
    hideOtherMonths: false,
    showCompletedInCal: true,
    showHolidayBadge: true,
    showFestivalBar: true,
    summaryRange: 'thisWeek',
  };

  function readSettings() {
    const saved = readUi().settings;
    return Object.assign({}, DEFAULT_SETTINGS, saved && typeof saved === 'object' ? saved : {});
  }

  function writeSettings(patch) {
    const next = Object.assign({}, readSettings(), patch);
    writeUi({ settings: next });
    return next;
  }

  function readUi() {
    try {
      const raw = window.localStorage.getItem(UI_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (error) {
      return {};
    }
  }

  function writeUi(patch) {
    try {
      const next = Object.assign({}, readUi(), patch);
      window.localStorage.setItem(UI_KEY, JSON.stringify(next));
    } catch (error) {
      /* storage may be unavailable */
    }
  }

  function relLabel(key) {
    const target = parseKey(key);
    const today = startOfDay(new Date());
    const delta = Math.round((target - today) / 86400000);
    let text = target.getMonth() + 1 + '月' + target.getDate() + '日';
    let color = BLUE;
    if (delta < 0) {
      color = RED;
      text += '，' + (delta === -1 ? '昨天' : delta === -2 ? '前天' : '延期' + -delta + '天');
    } else if (delta === 0) {
      text += '，今天';
    } else if (delta === 1) {
      text += '，明天';
    } else if (delta === 2) {
      text += '，后天';
    } else if (delta <= 6) {
      const weekday = target.getDay();
      text += '，' + (weekday === 6 ? WEEKENDS[0] : weekday === 0 ? WEEKENDS[1] : '周' + '日一二三四五六'[weekday]);
    } else if (delta <= 13 && target.getDay() === 1) {
      text += '，下周一';
    } else {
      text += '，剩余' + delta + '天';
    }
    return { text: text, color: color };
  }

  /* ------------------------------------------------------------------ api */

  async function apiGet(path) {
    const res = await fetch(API + path, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error((data && data.error) || 'HTTP ' + res.status);
    return data;
  }

  async function apiPost(path, body) {
    const res = await fetch(API + path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error((data && data.error) || 'HTTP ' + res.status);
    return data;
  }

  /* ---------------------------------------------------------------- icons */

  function CalIcon(props) {
    const size = (props && props.size) || 18;
    const color = (props && props.color) || 'currentColor';
    return h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: color, strokeWidth: 1.8, strokeLinecap: 'round',
    },
      h('rect', { x: 3, y: 5, width: 18, height: 16, rx: 2 }),
      h('line', { x1: 3, y1: 10, x2: 21, y2: 10 }),
      h('line', { x1: 8, y1: 3, x2: 8, y2: 7 }),
      h('line', { x1: 16, y1: 3, x2: 16, y2: 7 })
    );
  }

  function CheckIcon(props) {
    const size = (props && props.size) || 18;
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('rect', { x: 4, y: 4, width: 16, height: 16, rx: 3 }),
      h('polyline', { points: '8 12 11 15 16 9' })
    );
  }

  function SearchIcon(props) {
    const size = (props && props.size) || 18;
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' },
      h('circle', { cx: 11, cy: 11, r: 6 }),
      h('line', { x1: 16, y1: 16, x2: 21, y2: 21 })
    );
  }

  function TagIcon(props) {
    const size = (props && props.size) || 16;
    const color = (props && props.color) || 'currentColor';
    return h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: color, strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
    },
      h('path', { d: 'M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z' }),
      h('circle', { cx: 7, cy: 7, r: 1.5, fill: color, stroke: 'none' })
    );
  }

  function TrashIcon(props) {
    const size = (props && props.size) || 16;
    const color = (props && props.color) || 'currentColor';
    return h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: color, strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
    },
      h('path', { d: 'M3 6h18' }),
      h('path', { d: 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2' }),
      h('path', { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' }),
      h('line', { x1: 10, y1: 11, x2: 10, y2: 17 }),
      h('line', { x1: 14, y1: 11, x2: 14, y2: 17 })
    );
  }

  function UndoIcon(props) {
    const size = (props && props.size) || 16;
    const color = (props && props.color) || 'currentColor';
    return h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: color, strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
    },
      h('path', { d: 'M9 14L4 9l5-5' }),
      h('path', { d: 'M4 9h11a5 5 0 0 1 0 10h-3' })
    );
  }

  function GearIcon(props) {
    const size = (props && props.size) || 18;
    return h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
    },
      h('circle', { cx: 12, cy: 12, r: 3 }),
      h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' })
    );
  }

  /* --------------------------------------------------------------- styles */

  const S = {
    root: { display: 'flex', height: '100%', minHeight: 0, background: 'var(--dsw-alias-bg-primary,#fff)', color: 'var(--dsw-alias-text-primary,#2D3036)', fontFamily: 'system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif' },
    nav: { width: 48, flex: '0 0 48px', display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: 8, gap: 4, borderRight: '1px solid var(--dsw-alias-border-secondary,#EDEFF2)', background: 'var(--dsw-alias-bg-secondary,#F7F8FA)' },
    navBtn: { width: 36, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, cursor: 'pointer', color: '#6B7280', background: 'transparent', border: 'none' },
    navBtnOn: { background: 'rgba(45,107,228,.10)', color: BLUE },
    main: { flex: 1, minWidth: 0, position: 'relative', display: 'flex', flexDirection: 'column' },
    calendar: { flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' },
    header: { height: 52, flex: '0 0 52px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 12px 0 16px', gap: 8 },
    headerLeft: { display: 'flex', alignItems: 'center', gap: 6 },
    monthTitle: { fontSize: 18, fontWeight: 600, letterSpacing: 0.2, minWidth: 108 },
    monthCaret: { fontSize: 10, color: '#8A9099', opacity: 0, transition: 'opacity .15s ease' },
    monthCaretOn: { opacity: 1 },
    yearPicker: { position: 'fixed', zIndex: 80, background: '#fff', borderRadius: 10, border: '1px solid #EDEFF2', boxShadow: '0 10px 30px rgba(0,0,0,0.14)', padding: '10px 12px 12px', width: 292 },
    yearPickerHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
    yearPickerTitle: { fontSize: 15, fontWeight: 700, color: INK },
    yearPickerGrid: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 },
    yearPickerCell: { height: 40, borderRadius: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, color: '#2D3036', cursor: 'pointer', userSelect: 'none' },
    yearPickerCellOn: { width: 40, height: 40, borderRadius: '50%', background: '#4A4F57', color: '#fff', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center' },
    iconBtn: { width: 28, height: 28, border: '1px solid #E3E6EA', background: '#fff', borderRadius: 6, cursor: 'pointer', color: '#4B5563', fontSize: 16, padding: 0, lineHeight: '24px' },
    todayBtn: { height: 28, padding: '0 12px', border: '1px solid #E3E6EA', background: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 13, color: '#374151' },
    monthFloat: { position: 'absolute', top: 2, left: 8, fontSize: 24, fontWeight: 700, color: '#2D3036', pointerEvents: 'none', transition: 'opacity .7s ease', zIndex: 2 },
    scroll: { flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', position: 'relative' },
    weekBar: { position: 'sticky', top: 0, zIndex: 3, height: WEEK_H, display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', background: 'var(--dsw-alias-bg-primary,#fff)', borderBottom: '1px solid #EDEFF2' },
    weekCell: { display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: '#9AA0A8' },
    section: { display: 'flex', flexDirection: 'column', position: 'relative' },
    row: { display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', height: ROW_H },
    cell: { borderRight: '1px solid #F0F1F3', borderBottom: '1px solid #F0F1F3', padding: '4px 4px 2px', cursor: 'default', overflow: 'hidden', minWidth: 0, position: 'relative' },
    cellWeekend: { background: '#FAFAFB' },
    cellOutside: { opacity: 0.42 },
    cellToday: {},
    cellDrop: { background: '#DCE7FB' },
    dragGhost: { position: 'fixed', zIndex: 100, pointerEvents: 'none', background: '#8E9297', color: '#fff', fontSize: 12, lineHeight: '18px', padding: '2px 6px', borderRadius: 4, boxShadow: '0 6px 18px rgba(15,23,42,.25)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', opacity: 0.92, boxSizing: 'border-box' },
    cellHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', height: 22 },
    dayNum: { fontSize: 15, color: INK, lineHeight: '20px' },
    dayNumBadge: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      flex: '0 0 auto',
      width: 22,
      height: 22,
      minWidth: 22,
      maxWidth: 22,
      minHeight: 22,
      maxHeight: 22,
      borderRadius: '50%',
      background: '#2D3036',
      color: '#fff',
      fontSize: 12,
      fontWeight: 600,
      lineHeight: '22px',
      padding: 0,
      margin: 0,
      boxSizing: 'border-box',
      overflow: 'hidden',
      verticalAlign: 'middle',
      letterSpacing: 0,
    },
    dayNumToday: { color: BLUE, fontWeight: 700 },
    dayNumOutside: { color: '#B7BCC3' },
    lunar: { fontSize: 11, color: '#A0A5AC', lineHeight: '18px' },
    cellBody: { display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 2 },
    bar: { fontSize: 12, lineHeight: '18px', padding: '0 6px', borderRadius: 4, background: '#8E9297', color: '#FFFFFF', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'pointer', userSelect: 'none' },
    barDone: { background: '#C9CDD3', color: '#FFFFFF' },
    more: { fontSize: 11, color: SUB, paddingLeft: 6, cursor: 'pointer' },
    addCard: { position: 'fixed', boxSizing: 'border-box', width: 368, zIndex: 60, background: '#fff', borderRadius: 14, boxShadow: '0 12px 40px rgba(15,23,42,.18),0 2px 8px rgba(15,23,42,.08)', padding: '14px 16px 8px', border: '1px solid #EEF0F3' },
    dateRow: { display: 'flex', alignItems: 'center', gap: 8, height: 26 },
    divider: { height: 1, background: LINE, margin: '10px 0 6px' },
    titleInput: { width: '100%', border: 'none', outline: 'none', fontSize: 17, fontWeight: 500, padding: '6px 0', background: 'transparent', color: INK, resize: 'none', overflow: 'hidden', fontFamily: 'inherit', lineHeight: 1.45, whiteSpace: 'pre-wrap', wordBreak: 'break-word', boxSizing: 'border-box' },
    noteInput: { width: '100%', border: 'none', outline: 'none', resize: 'none', fontSize: 14, minHeight: 132, padding: '6px 0', background: 'transparent', color: '#374151', fontFamily: 'inherit' },
    chipRow: { display: 'flex', flexWrap: 'wrap', gap: 6, padding: '4px 0' },
    chip: { fontSize: 12, color: BLUE, background: 'rgba(45,107,228,.10)', borderRadius: 10, padding: '2px 8px' },
    chipAdd: { fontSize: 12, color: SUB, border: '1px dashed #D5D9DE', borderRadius: 10, padding: '2px 8px', cursor: 'pointer' },
    chipHover: { paddingRight: 4 },
    chipX: { marginLeft: 5, cursor: 'pointer', color: '#6B7280', fontSize: 12, lineHeight: '14px' },
    cardFoot: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 30 },
    dots: { cursor: 'pointer', color: SUB, fontSize: 18, letterSpacing: 1, padding: '0 4px' },
    menu: { position: 'absolute', right: 14, bottom: 42, background: '#fff', borderRadius: 10, boxShadow: '0 8px 28px rgba(15,23,42,.16)', border: '1px solid #EEF0F3', padding: 6, minWidth: 150, zIndex: 70 },
    menuItem: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', fontSize: 14, borderRadius: 6, cursor: 'pointer', color: INK },
    detail: { position: 'fixed', right: 12, top: 72, width: 344, maxHeight: 'calc(100vh - 120px)', overflowY: 'auto', zIndex: 60, background: '#fff', borderRadius: 14, boxShadow: '0 12px 40px rgba(15,23,42,.18)', padding: '14px 16px', border: '1px solid #EEF0F3' },
    check: { width: 18, height: 18, borderRadius: '50%', border: '1.5px solid #C9CDD3', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#fff', fontSize: 11, flex: '0 0 18px', boxSizing: 'border-box' },
    checkOn: { width: 18, height: 18, borderRadius: 5, border: 'none', background: '#D2D5D9', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#fff', fontSize: 12, fontWeight: 600, flex: '0 0 18px', boxSizing: 'border-box' },
    close: { cursor: 'pointer', color: SUB, fontSize: 18, lineHeight: '18px' },
    spacer: { flex: 1 },
    doneText: { color: '#A8ADB4' },
    danger: { color: RED, fontSize: 13, cursor: 'pointer' },
    tagPanel: { position: 'fixed', right: 20, top: 150, width: 300, maxHeight: 420, zIndex: 80, background: '#fff', borderRadius: 12, boxShadow: '0 12px 40px rgba(15,23,42,.2)', border: '1px solid #EEF0F3', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
    tagSearchRow: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, padding: '10px 12px', borderBottom: '1px solid #EDEFF2', color: SUB },
    tagChip: { display: 'inline-flex', alignItems: 'center', gap: 4, background: '#F0F1F3', borderRadius: 6, padding: '2px 6px', fontSize: 12, color: INK },
    tagChipX: { cursor: 'pointer', color: SUB, fontSize: 12 },
    tagSearch: { flex: 1, border: 'none', outline: 'none', fontSize: 13, color: INK },
    tagList: { overflowY: 'auto', flex: 1, minHeight: 0, padding: '6px 0' },
    tagItem: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', fontSize: 13, cursor: 'pointer', color: INK },
    checkBox: { width: 16, height: 16, borderRadius: 4, border: '1.5px solid #C9CED5', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 11 },
    checkBoxOn: { width: 16, height: 16, borderRadius: 4, border: '1.5px solid ' + BLUE, background: BLUE, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 11 },
    tagFoot: { display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '10px 12px', borderTop: '1px solid #EDEFF2' },
    btn: { height: 30, padding: '0 14px', borderRadius: 6, border: 'none', background: BLUE, color: '#fff', fontSize: 13, cursor: 'pointer' },
    btnGhost: { height: 30, padding: '0 14px', borderRadius: 6, border: '1px solid #E3E6EA', background: '#fff', color: '#374151', fontSize: 13, cursor: 'pointer' },
    error: { position: 'fixed', left: '50%', bottom: 24, transform: 'translateX(-50%)', background: '#FEF2F2', color: '#B91C1C', border: '1px solid #FECACA', borderRadius: 8, padding: '8px 14px', fontSize: 13, zIndex: 90, cursor: 'pointer' },
    ctxMenu: { position: 'fixed', zIndex: 95, background: '#fff', borderRadius: 10, boxShadow: '0 8px 28px rgba(15,23,42,.18)', border: '1px solid #EEF0F3', padding: 6, minWidth: 150 },
    ctxItem: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', fontSize: 14, borderRadius: 6, cursor: 'pointer', color: INK },
    ctxDanger: { color: RED },
    dayPanel: { position: 'fixed', zIndex: 95, boxSizing: 'border-box', width: 280, maxHeight: 380, background: '#fff', borderRadius: 12, boxShadow: '0 12px 36px rgba(15,23,42,.2)', border: '1px solid #EEF0F3', display: 'flex', flexDirection: 'column', padding: '10px 12px' },
    dayPanelTitle: { fontSize: 14, fontWeight: 600, marginBottom: 8, color: INK },
    dayPanelList: { overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 },
    dayPanelRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 4px', borderRadius: 6, cursor: 'pointer' },
    dayPanelText: { fontSize: 13, color: INK, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
    dayNumWrap: { position: 'relative', display: 'inline-block' },
    badgeOff: { position: 'absolute', top: -4, right: -11, fontSize: 8, lineHeight: '10px', padding: '0 2px', borderRadius: 3, background: '#3BA55D', color: '#fff' },
    badgeWork: { position: 'absolute', top: -4, right: -11, fontSize: 8, lineHeight: '10px', padding: '0 2px', borderRadius: 3, background: '#E5534B', color: '#fff' },
    festBar: { fontSize: 11, lineHeight: '16px', padding: '0 6px', borderRadius: 4, background: '#E7F0FA', color: '#5B7FA8', cursor: 'pointer', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
    festPanel: { position: 'fixed', zIndex: 96, boxSizing: 'border-box', width: 280, background: '#fff', borderRadius: 12, boxShadow: '0 12px 36px rgba(15,23,42,.2)', border: '1px solid #EEF0F3', padding: '14px 16px' },
    festTitle: { fontSize: 16, fontWeight: 600, marginBottom: 10, color: INK },
    festRow: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#4B5563', padding: '4px 0' },
    festIcon: { color: SUB, fontSize: 13 },
    festFoot: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: INK, borderTop: '1px solid #F2F3F5', marginTop: 12, paddingTop: 12 },
    dayPanelBar: { fontSize: 13, lineHeight: '22px', padding: '2px 8px', borderRadius: 4, background: '#8E9297', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'pointer', userSelect: 'none' },
    lastRow: { display: 'flex', alignItems: 'center', gap: 3 },
    moreBox: { fontSize: 10, color: SUB, background: '#F0F1F3', borderRadius: 4, padding: '0 4px', lineHeight: '16px', cursor: 'pointer', flex: '0 0 auto' },
    tvRoot: { display: 'flex', flex: 1, minHeight: 0 },
    tvSide: { width: 200, flex: '0 0 200px', borderRight: '1px solid #EDEFF2', overflowY: 'auto', padding: '8px 8px' },
    tvNavItem: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '8px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 14, color: INK },
    tvNavItemOn: { background: '#F0F1F3', fontWeight: 600 },
    tvNavCount: { color: SUB, fontSize: 12 },
    tvSideLabel: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: SUB, padding: '14px 10px 6px' },
    tvAddTagBtn: { cursor: 'pointer', fontSize: 15, lineHeight: '16px', color: SUB, padding: '0 4px', borderRadius: 4, userSelect: 'none' },
    dialogMask: { position: 'fixed', inset: 0, background: 'rgba(15,23,42,.28)', zIndex: 130, display: 'flex', alignItems: 'center', justifyContent: 'center' },
    dialog: { width: 430, background: '#fff', borderRadius: 14, boxShadow: '0 20px 60px rgba(15,23,42,.25)', padding: '18px 20px' },
    dialogTitle: { fontSize: 16, fontWeight: 600, marginBottom: 12, color: INK },
    dialogText: { fontSize: 13, color: SUB, marginBottom: 16 },
    dialogInput: { width: '100%', boxSizing: 'border-box', height: 36, border: '1px solid #E3E6EA', borderRadius: 8, padding: '0 10px', fontSize: 14, outline: 'none', marginBottom: 16, color: INK },
    dialogFoot: { display: 'flex', justifyContent: 'flex-end', gap: 10 },
    dialogBtn: { height: 32, padding: '0 16px', borderRadius: 6, border: 'none', background: '#5A5F66', color: '#fff', fontSize: 13, cursor: 'pointer' },
    tvTagRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 13, color: INK },
    tvTagRowOn: { background: '#F0F1F3', fontWeight: 600 },
    tvTagName: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
    tvMain: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
    tvHead: { display: 'flex', alignItems: 'center', gap: 8, height: 52, padding: '0 16px' },
    tvTitle: { fontSize: 18, fontWeight: 600 },
    tvAddWrap: { padding: '0 16px 8px' },
    tvAddInput: { width: '100%', boxSizing: 'border-box', height: 36, border: '1px solid #EDEFF2', background: '#FAFAFB', borderRadius: 8, padding: '0 12px', fontSize: 14, outline: 'none' },
    tvList: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 16px 16px' },
    tvGroupHead: { display: 'flex', alignItems: 'center', gap: 6, padding: '10px 0 6px', cursor: 'pointer', color: INK, fontSize: 14, fontWeight: 600 },
    tvGroupCount: { color: SUB, fontWeight: 400, fontSize: 13 },
    tvGroupBody: { display: 'flex', flexDirection: 'column' },
    taskRow: { display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 6px', borderRadius: 8, cursor: 'pointer' },
    rowCheck: { width: 18, height: 18, borderRadius: '50%', border: '1.5px solid #C9CDD3', flex: '0 0 18px', marginTop: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 11, cursor: 'pointer', boxSizing: 'border-box' },
    rowCheckOn: { width: 18, height: 18, borderRadius: 5, border: 'none', background: '#D2D5D9', flex: '0 0 18px', marginTop: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 12, cursor: 'pointer', boxSizing: 'border-box' },
    rowMain: { flex: 1, minWidth: 0 },
    rowTitle: { fontSize: 14, color: INK, lineHeight: '20px' },
    rowTitleDone: { color: '#A8ADB4' },
    rowMeta: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 2, flexWrap: 'wrap' },
    rowTag: { fontSize: 11, color: SUB, background: '#F2F3F5', borderRadius: 6, padding: '1px 6px' },
    tvSideDivider: { height: 1, background: '#EDEFF2', margin: '8px 6px' },
    tvClearBtn: { marginLeft: 'auto', fontSize: 12, color: SUB, cursor: 'pointer', padding: '4px 10px', borderRadius: 6, border: '1px solid #E3E6EA', transition: 'background .15s ease', userSelect: 'none' },
    trashDetailPane: { width: 340, flex: '0 0 340px', borderLeft: '1px solid #EDEFF2', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
    sumWrap: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' },
    sumBar: { display: 'flex', gap: 8, padding: '0 16px 10px', flexWrap: 'wrap' },
    sumBtn: { height: 32, padding: '0 10px', border: '1px solid #E3E6EA', background: '#fff', borderRadius: 8, fontSize: 13, color: INK, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 },
    sumBtnOn: { borderColor: BLUE, color: BLUE },
    sumCaret: { fontSize: 10, color: SUB, marginLeft: 2 },
    fPop: { position: 'absolute', top: 38, left: 0, zIndex: 70, background: '#fff', borderRadius: 10, boxShadow: '0 10px 30px rgba(15,23,42,.16)', border: '1px solid #EEF0F3', padding: 6, minWidth: 200, maxHeight: 360, overflowY: 'auto' },
    fItem: { display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 13, color: INK },
    fItemOn: { color: BLUE },
    fDivider: { height: 1, background: LINE, margin: '6px 0' },
    fDateRow: { display: 'flex', gap: 6, padding: '6px 10px' },
    fDate: { width: 120, height: 28, border: '1px solid #E3E6EA', borderRadius: 6, padding: '0 6px', fontSize: 12 },
    fFoot: { display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '8px 4px 2px' },
    sumList: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 16px 16px' },
    sumRangeTitle: { fontSize: 16, fontWeight: 600, padding: '8px 0 2px' },
    sumGroupTitle: { fontSize: 14, fontWeight: 600, padding: '12px 0 6px', color: INK },
    sumItem: { fontSize: 13, color: INK, padding: '4px 0 4px 12px' },
    mark: { background: '#FFF3B0', color: 'inherit', padding: 0, borderRadius: 2 },
    searchOverlay: { position: 'fixed', zIndex: 120, width: 540, background: '#fff', borderRadius: 14, boxShadow: '0 18px 50px rgba(15,23,42,.22)', border: '1px solid #EEF0F3', overflow: 'hidden' },
    searchHead: { display: 'flex', alignItems: 'center', gap: 8, padding: '14px 16px', borderBottom: '1px solid #EDEFF2', color: SUB, cursor: 'move' },
    searchInput: { flex: 1, border: 'none', outline: 'none', fontSize: 16, color: INK, background: 'transparent' },
    searchClose: { cursor: 'pointer', color: SUB, fontSize: 20, lineHeight: '20px', padding: '0 4px' },
    searchBody: { maxHeight: 420, overflowY: 'auto', padding: '6px 0 10px' },
    searchRow: { display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 16px', cursor: 'pointer' },
    searchRowMain: { flex: 1, minWidth: 0 },
    searchRowTitle: { fontSize: 14, color: INK, lineHeight: '20px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
    searchRowTitleDone: { color: '#A8ADB4' },
    searchRowMeta: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 },
    searchHistoryRow: { padding: '9px 16px', fontSize: 14, color: INK, cursor: 'pointer' },
    searchClear: { textAlign: 'center', color: SUB, fontSize: 12, padding: '10px 0 4px', cursor: 'pointer' },
    searchEmpty: { color: SUB, fontSize: 13, padding: '18px 16px' },
    searchMore: { textAlign: 'center', color: BLUE, fontSize: 13, padding: '8px 0 2px', cursor: 'pointer' },
    searchView: { flex: 1, minHeight: 0, display: 'flex' },
    searchListPane: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' },
    searchDetailPane: { width: 360, flex: '0 0 360px', borderLeft: '1px solid #EDEFF2', background: '#fff', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
    settingsRoot: { display: 'flex', flex: 1, minHeight: 0 },
    settingsSide: { width: 160, flex: '0 0 160px', borderRight: '1px solid #EDEFF2', padding: '8px 8px', overflowY: 'auto' },
    settingsMain: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
    settingsPane: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 24px 24px' },
    settingRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '14px 0', borderBottom: '1px solid #F2F3F5' },
    settingMain: { flex: 1, minWidth: 0 },
    settingLabel: { fontSize: 14, color: INK },
    settingHint: { fontSize: 12, color: SUB, marginTop: 2, wordBreak: 'break-all' },
    seg: { display: 'flex', border: '1px solid #E3E6EA', borderRadius: 8, overflow: 'hidden', flex: '0 0 auto' },
    segItem: { padding: '5px 12px', fontSize: 13, color: INK, cursor: 'pointer', background: '#fff', borderRight: '1px solid #E3E6EA' },
    segItemOn: { background: '#F0F1F3', fontWeight: 600, color: BLUE },
    switchBox: { width: 40, height: 22, borderRadius: 11, background: '#D5D9DE', position: 'relative', cursor: 'pointer', transition: 'background .15s ease', flex: '0 0 auto' },
    switchBoxOn: { background: BLUE },
    switchKnob: { position: 'absolute', top: 2, left: 2, width: 18, height: 18, borderRadius: '50%', background: '#fff', transition: 'left .15s ease' },
    switchKnobOn: { left: 20 },


    tagItemOn: { color: BLUE },
    tagTextOn: { color: BLUE },
    tagCheck: { marginLeft: 'auto', color: BLUE, fontSize: 14 },
    empty: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9AA0A8', fontSize: 14, gap: 8 },
  };

  /* ------------------------------------------------------------ components */

  function TaskBar(props) {
    const item = props.item;
    return h('div', {
      'data-task': '1',
      title: item.title,
      onClick: function (event) {
        event.stopPropagation();
        props.onOpen(item, event);
      },
      onPointerDown: function (event) {
        if (props.onPointerDown) props.onPointerDown(item, event);
      },
      onContextMenu: function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (props.onMenu) props.onMenu(item, event.clientX, event.clientY);
      },
      style: Object.assign({}, S.bar, item.done ? S.barDone : null, props.style || null, props.dragging ? { opacity: 0.35 } : null),
    }, item.title);
  }

  function AddCard(props) {
    const draft = props.draft;
    const rel = relLabel(draft.date);
    const [title, setTitle] = useState('');
    const [note, setNote] = useState('');
    const [selTags, setSelTags] = useState([]);
    const [menu, setMenu] = useState(false);
    const [tagOpen, setTagOpen] = useState(false);
    const [tagPos, setTagPos] = useState(null);
    const [noteFocused, setNoteFocused] = useState(false);
    const inputRef = useRef(null);
    const cardRef = useRef(null);

    useEffect(function () {
      if (inputRef.current) inputRef.current.focus();
    }, []);

    // Any press outside the card closes it — and saves first when there is a title.
    useEffect(function () {
      function onDown(event) {
        const target = event.target;
        if (!target || !target.closest) return;
        if (cardRef.current && !cardRef.current.contains(target)) {
          if (title.trim()) save();
          else props.onClose();
        }
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () {
        window.removeEventListener('pointerdown', onDown, true);
      };
    }, [title, note, selTags]);

    function save() {
      const value = title.trim();
      if (!value) return;
      props.onSave({ title: value, note: note.trim(), tags: selTags, date: draft.date });
    }

    function onTitleKey(event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        save();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        props.onClose();
      }
    }

    function onNoteKey(event) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        save();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        props.onClose();
      }
    }

    return h('div', { ref: cardRef, 'data-addcard': '1', style: Object.assign({}, S.addCard, { left: draft.x, top: draft.y }) },
      h('div', { style: S.dateRow },
        h(CalIcon, { size: 16, color: rel.color }),
        h('span', { style: { color: rel.color, fontSize: 15, fontWeight: 500 } }, rel.text)
      ),
      h('div', { style: S.divider }),
      h('input', {
        ref: inputRef, value: title, placeholder: '准备做什么?', onChange: function (e) { setTitle(e.target.value); }, onKeyDown: onTitleKey,
        style: Object.assign({}, S.titleInput),
      }),
      h('textarea', {
        value: note,
        placeholder: noteFocused ? '输入内容' : '',
        onFocus: function () { setNoteFocused(true); },
        onBlur: function () { setNoteFocused(false); },
        onChange: function (e) { setNote(e.target.value); },
        onKeyDown: onNoteKey,
        style: S.noteInput,
      }),
      selTags.length ? h('div', { style: S.chipRow }, selTags.map(function (tag) {
        return h('span', { key: tag, style: S.chip }, '#' + tag);
      })) : null,
      h('div', { style: S.cardFoot },
        h('div', null),
        h('div', { style: S.dots, onClick: function (e) { e.stopPropagation(); setMenu(!menu); } }, '···'),
        menu ? h('div', { style: S.menu },
          h('div', {
            style: S.menuItem,
            onMouseEnter: function (event) {
              const rect = event.currentTarget.getBoundingClientRect();
              setTagPos({ x: rect.left, y: rect.bottom + 4, maxHeight: Math.max(160, Math.min(420, window.innerHeight - rect.bottom - 20)) });
              setTagOpen(true);
            },
            onClick: function (e) { e.stopPropagation(); setMenu(false); setTagOpen(true); },
          }, h(TagIcon, { size: 15, color: '#6B7280' }), h('span', null, '标签'))
        ) : null
      ),
      tagOpen ? h(TagPicker, {
        value: selTags,
        tags: props.tags,
        x: tagPos ? tagPos.x : undefined,
        y: tagPos ? tagPos.y : undefined,
        maxHeight: tagPos ? tagPos.maxHeight : undefined,
        onCommit: function (value) { setSelTags(value); },
        onClose: function () { setTagOpen(false); },
      }) : null
    );
  }

  function TagPicker(props) {
    const [query, setQuery] = useState('');
    const [sel, setSel] = useState(props.value || []);
    const list = (props.tags || []).filter(function (tag) {
      return !query || tag.indexOf(query) >= 0;
    });

    function toggle(tag) {
      const next = sel.indexOf(tag) >= 0 ? sel.filter(function (x) { return x !== tag; }) : sel.concat(tag);
      setSel(next);
      dirtyRef.current = true;
    }

    const dirtyRef = useRef(false);
    const selRef = useRef(sel);
    selRef.current = sel;

    // Commit once when the panel goes away, instead of on every toggle.
    useEffect(function () {
      return function () {
        if (dirtyRef.current && props.onCommit) props.onCommit(selRef.current);
      };
    }, []);

    useEffect(function () {
      function onDown(event) {
        const target = event.target;
        if (target && target.closest && target.closest('[data-tagpanel]')) return;
        props.onClose();
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () { window.removeEventListener('pointerdown', onDown, true); };
    }, []);

    const style = Object.assign({}, S.tagPanel);
    style.transition = 'opacity .2s ease';
    if (props.fading) style.opacity = 0;
    if (props.x != null) {
      style.left = Math.max(8, Math.min(props.x, window.innerWidth - 308));
      style.top = Math.max(8, props.y || 0);
      style.right = 'auto';
      if (props.maxHeight) style.maxHeight = props.maxHeight;
    }

    return h('div', {
      style: style,
      'data-ctxmenu': '1',
      'data-tagpanel': '1',
      onMouseEnter: props.onMouseEnter,
      onMouseLeave: props.onMouseLeave,
    },
      h('div', { style: S.tagSearchRow },
        sel.map(function (tag) {
          return h('span', { key: tag, style: S.tagChip },
            tag,
            h('span', { style: S.tagChipX, onClick: function () { toggle(tag); } }, '×')
          );
        }),
        h('input', {
          autoFocus: true, value: query, placeholder: '输入标签',
          onChange: function (e) { setQuery(e.target.value); },
          style: S.tagSearch,
        })
      ),
      h('div', { style: S.tagList },
        list.length === 0
          ? h('div', { style: { padding: '10px 14px', color: SUB, fontSize: 13 } }, '没有匹配的标签')
          : list.map(function (tag) {
            const on = sel.indexOf(tag) >= 0;
            return h('div', {
              key: tag,
              style: Object.assign({}, S.tagItem, on ? S.tagItemOn : null),
              onClick: function () { toggle(tag); },
            },
              h(TagIcon, { size: 15, color: on ? BLUE : '#C3C8CF' }),
              h('span', { style: on ? S.tagTextOn : null }, tag),
              on ? h('span', { style: S.tagCheck }, '✓') : null
            );
          })
      )
    );
  }

  function DetailPanel(props) {
    const item = props.item;
    const itemRef = useRef(item);
    itemRef.current = item;
    const rel = relLabel(item.date);
    const [title, setTitle] = useState(item.title);
    const [note, setNote] = useState(item.note || '');
    const [tagOpen, setTagOpen] = useState(false);
    const [tagClosing, setTagClosing] = useState(false);
    const [tagPos, setTagPos] = useState(null);
    const [hoverTag, setHoverTag] = useState(null);
    const tagCloseTimerRef = useRef(null);
    const [noteFocused, setNoteFocused] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const titleRef = useRef(null);
    // Removing an input from the DOM never fires blur. Track pending edits so an
    // unmount (blank click closes from a capture-phase pointerdown, menu, remove,
    // item switch) still flushes them instead of dropping the text.
    const dirtyRef = useRef(false);
    const latestRef = useRef({ title: item.title, note: item.note || '' });
    latestRef.current = { title: title, note: note };
    const tags = item.tags || [];

    // Long titles must wrap instead of overflowing the panel: the title editor is
    // a one-row textarea that grows to fit its content.
    useLayoutEffect(function () {
      const node = titleRef.current;
      if (!node) return;
      node.style.height = 'auto';
      node.style.height = node.scrollHeight + 'px';
    }, [title, item.id]);

    useEffect(function () {
      setTitle(item.title);
      setNote(item.note || '');
      setMenuOpen(false);
    }, [item.id]);

    function commit() {
      const value = title.trim();
      if (!value) return;
      if (value === item.title && note === (item.note || '')) {
        dirtyRef.current = false;
        return;
      }
      dirtyRef.current = false;
      props.onUpdate({ id: item.id, title: value, note: note });
    }

    // Unmount fallback: blur never fires for a removed element, so flush here.
    // The panel is keyed by item id (see the DetailPanel call sites), which keeps
    // this cleanup bound to the item this instance rendered.
    useEffect(function () {
      return function () {
        if (!dirtyRef.current) return;
        const current = latestRef.current || {};
        const value = String(current.title == null ? '' : current.title).trim();
        if (!value) return;
        const owner = itemRef.current;
        if (!owner) return;
        const nextNote = String(current.note == null ? '' : current.note);
        if (value === owner.title && nextNote === (owner.note || '')) return;
        dirtyRef.current = false;
        props.onUpdate({ id: owner.id, title: value, note: nextNote });
      };
    }, []);

    function placeTagPanel(rect) {
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const goUp = below < 300 && above > below;
      const maxHeight = Math.max(160, Math.min(420, goUp ? above : below));
      const y = goUp ? rect.top - maxHeight - 6 : rect.bottom + 6;
      setTagPos({ x: rect.left, y: Math.max(8, y), maxHeight: maxHeight });
      setTagOpen(true);
    }

    function placeTagPanelRight(rect) {
      const W = 300;
      let x = rect.right + 8;
      if (x + W > window.innerWidth - 8) x = rect.left - W - 8;
      x = Math.max(8, x);
      const y = Math.max(8, rect.top - 4);
      const maxHeight = Math.max(160, Math.min(420, window.innerHeight - y - 12));
      setTagPos({ x: x, y: y, maxHeight: maxHeight });
      setTagOpen(true);
    }

    function cancelTagClose() {
      if (tagCloseTimerRef.current) {
        clearTimeout(tagCloseTimerRef.current);
        tagCloseTimerRef.current = null;
      }
      setTagClosing(false);
    }

    function scheduleTagClose() {
      cancelTagClose();
      tagCloseTimerRef.current = setTimeout(function () {
        setTagClosing(true);
        tagCloseTimerRef.current = setTimeout(function () {
          setTagOpen(false);
          setTagClosing(false);
          tagCloseTimerRef.current = null;
        }, 200);
      }, 180);
    }

    const panelStyle = Object.assign({}, S.detail);
    if (props.inline) {
      panelStyle.position = 'relative';
      panelStyle.left = 'auto';
      panelStyle.right = 'auto';
      panelStyle.top = 'auto';
      panelStyle.width = '100%';
      panelStyle.maxWidth = 'none';
      panelStyle.maxHeight = 'none';
      panelStyle.height = '100%';
      panelStyle.borderRadius = 0;
      panelStyle.boxShadow = 'none';
      panelStyle.border = 'none';
      panelStyle.overflowY = 'auto';
    } else if (props.pos) {
      if (typeof props.pos.right === 'number') {
        panelStyle.right = props.pos.right;
        panelStyle.left = 'auto';
      } else {
        panelStyle.left = props.pos.x;
        panelStyle.right = 'auto';
      }
      panelStyle.top = props.pos.y;
    }

    return h('div', { style: panelStyle, 'data-detail': '1' },
      h('div', { style: S.dateRow },
        item.done
          ? h('div', { key: 'done', style: S.checkOn, onClick: function () { props.onToggle(item); } }, '✓')
          : h('div', { key: 'open', style: S.check, onClick: function () { props.onToggle(item); } }),
        h('span', { style: { color: rel.color, fontSize: 15 } }, rel.text),
        h('div', { style: S.spacer }),
        h('div', { style: S.close, onClick: props.onClose }, '×')
      ),
      h('div', { style: S.divider }),
      h('textarea', {
        ref: titleRef,
        value: title,
        rows: 1,
        onChange: function (e) { dirtyRef.current = true; setTitle(e.target.value); },
        onBlur: commit,
        onKeyDown: function (e) {
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        },
        style: S.titleInput,
      }),
      h('textarea', {
        value: note,
        placeholder: noteFocused ? '输入内容' : '',
        onFocus: function () { setNoteFocused(true); },
        onBlur: function () { setNoteFocused(false); commit(); },
        onChange: function (e) { dirtyRef.current = true; setNote(e.target.value); },
        style: Object.assign({}, S.noteInput, { minHeight: 88 }),
      }),
      h('div', { style: S.chipRow },
        tags.map(function (tag) {
          const hovered = hoverTag === tag;
          return h('span', {
            key: tag,
            style: Object.assign({}, S.chip, hovered ? S.chipHover : null),
            onMouseEnter: function () { setHoverTag(tag); },
            onMouseLeave: function () { setHoverTag(null); },
          },
            '#' + tag,
            hovered ? h('span', {
              style: S.chipX,
              onClick: function (event) {
                event.stopPropagation();
                props.onUpdate({ id: item.id, tags: tags.filter(function (t) { return t !== tag; }) });
                setHoverTag(null);
              },
            }, '×') : null
          );
        }),
        h('span', {
          style: S.chipAdd,
          onClick: function (event) {
            const rect = event.currentTarget.getBoundingClientRect();
            placeTagPanel(rect);
          },
        }, '+ 标签')
      ),
      h('div', { style: S.cardFoot },
        h('div', { style: S.spacer }),
        h('div', { style: S.dots, onClick: function (e) { e.stopPropagation(); setMenuOpen(!menuOpen); } }, '···'),
        menuOpen ? h('div', { style: S.menu },
          h('div', {
            style: S.menuItem,
            onMouseEnter: function (event) {
              cancelTagClose();
              placeTagPanelRight(event.currentTarget.getBoundingClientRect());
            },
            onMouseLeave: scheduleTagClose,
            onClick: function (event) {
              cancelTagClose();
              placeTagPanelRight(event.currentTarget.getBoundingClientRect());
            },
          }, h(TagIcon, { size: 15, color: '#6B7280' }), h('span', null, '标签')),
          h('div', {
            style: Object.assign({}, S.menuItem, S.ctxDanger),
            onClick: function () { setMenuOpen(false); props.onRemove(item); },
          }, h(TrashIcon, { size: 15, color: RED }), h('span', null, '删除'))
        ) : null
      ),
      tagOpen ? h(TagPicker, {
        key: item.id,
        value: tags,
        tags: props.tags,
        x: tagPos ? tagPos.x : undefined,
        y: tagPos ? tagPos.y : undefined,
        maxHeight: tagPos ? tagPos.maxHeight : undefined,
        fading: tagClosing,
        onMouseEnter: cancelTagClose,
        onMouseLeave: scheduleTagClose,
        onCommit: function (value) { props.onUpdate({ id: itemRef.current.id, tags: value }); },
        onClose: function () { setTagOpen(false); },
      }) : null
    );
  }

  function TaskRow(props) {
    const item = props.item;
    const rel = relLabel(item.date);
    return h('div', {
      style: S.taskRow,
      onMouseEnter: function (event) { event.currentTarget.style.background = '#FAFAFB'; },
      onMouseLeave: function (event) { event.currentTarget.style.background = 'transparent'; },
    },
      item.done
        ? h('div', { style: S.rowCheckOn, onClick: function (event) { event.stopPropagation(); props.onToggle(item); } }, '✓')
        : h('div', { style: S.rowCheck, onClick: function (event) { event.stopPropagation(); props.onToggle(item); } }),
      h('div', { style: S.rowMain, onClick: function () { props.onOpen(item); } },
        h('div', { style: Object.assign({}, S.rowTitle, item.done ? S.rowTitleDone : null) }, item.title),
        h('div', { style: S.rowMeta },
          h('span', { style: { color: rel.color, fontSize: 12 } }, rel.text),
          (item.tags || []).map(function (tag) {
            return h('span', { key: tag, style: S.rowTag }, '#' + tag);
          })
        )
      )
    );
  }

  function TaskView(props) {
    const items = props.items;
    const tags = props.tags;
    const today = props.today;
    const todayStr = dateKey(today);
    const [active, setActive] = useState(function () {
      const saved = readUi().taskActive;
      return saved && saved.kind ? saved : { kind: 'today' };
    });
    const [collapsed, setCollapsed] = useState({ done: true });
    const [draft, setDraft] = useState('');
    const [ctx, setCtx] = useState(null);
    const [tagMenu, setTagMenu] = useState(null);
    const [tagDialog, setTagDialog] = useState(null);

    useEffect(function () { writeUi({ taskActive: active }); }, [active]);

    useEffect(function () {
      if (!tagMenu) return undefined;
      function onDown(event) {
        if (event.button !== 0) return;
        const target = event.target;
        if (target && target.closest && target.closest('[data-tagmenu]')) return;
        setTagMenu(null);
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () { window.removeEventListener('pointerdown', onDown, true); };
    }, [tagMenu]);

    function submitTag() {
      if (!tagDialog) return;
      const value = (tagDialog.value || '').trim();
      if (!value) return;
      if (tagDialog.mode === 'add') {
        props.onTagAction('addTag', { name: value });
      } else if (tagDialog.mode === 'rename') {
        props.onTagAction('renameTag', { from: tagDialog.tag, to: value });
        if (active.kind === 'tag' && active.tag === tagDialog.tag) setActive({ kind: 'tag', tag: value });
      }
      setTagDialog(null);
    }

    useEffect(function () {
      if (!ctx) return undefined;
      function onDown(event) {
        if (event.button !== 0) return;
        const target = event.target;
        if (target && target.closest && target.closest('[data-trashmenu]')) return;
        setCtx(null);
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () { window.removeEventListener('pointerdown', onDown, true); };
    }, [ctx]);

    const isTrash = active.kind === 'trash';
    const trashSorted = props.trash.slice().sort(function (a, b) {
      return String(b.deletedAt || '').localeCompare(String(a.deletedAt || ''));
    });

    const weekEndKey = dateKey(addDays(today, 6));
    const weekStartKey = dateKey(addDays(today, -6));

    function isDoneToday(item) {
      return !!(item.done && item.doneAt && dateKey(new Date(item.doneAt)) === todayStr);
    }

    function isDoneInRange(item, fromKey, toKey) {
      if (!item.done || !item.doneAt) return false;
      const key = dateKey(new Date(item.doneAt));
      return key >= fromKey && key <= toKey;
    }

    function openCount(kind, tag) {
      let count = 0;
      for (const item of items) {
        if (item.done) continue;
        if (kind === 'today') {
          if (item.date <= todayStr) count += 1;
        } else if (kind === 'week') {
          if (item.date <= weekEndKey) count += 1;
        } else if (kind === 'tag') {
          if ((item.tags || []).indexOf(tag) >= 0) count += 1;
        }
      }
      return count;
    }

    function sortOpen(list) {
      return list.slice().sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return String(a.time || '99:99').localeCompare(String(b.time || '99:99'));
      });
    }

    function sortDone(list) {
      return list.slice().sort(function (a, b) {
        return String(b.doneAt || '').localeCompare(String(a.doneAt || ''));
      });
    }

    function groups() {
      const out = [];
      if (active.kind === 'today') {
        const overdue = sortOpen(items.filter(function (it) { return !it.done && it.date < todayStr; }));
        const due = sortOpen(items.filter(function (it) { return !it.done && it.date === todayStr; }));
        const done = sortDone(items.filter(isDoneToday));
        if (overdue.length) out.push({ key: 'overdue', title: '已过期', items: overdue });
        if (due.length) out.push({ key: 'due', title: '今天', items: due });
        if (done.length) out.push({ key: 'done', title: '已完成', items: done });
      } else if (active.kind === 'week') {
        const overdue = sortOpen(items.filter(function (it) { return !it.done && it.date < todayStr; }));
        if (overdue.length) out.push({ key: 'overdue', title: '已过期', items: overdue });
        for (let i = 0; i <= 6; i += 1) {
          const day = addDays(today, i);
          const key = dateKey(day);
          const list = sortOpen(items.filter(function (it) { return !it.done && it.date === key; }));
          if (list.length) {
            const label = i === 0 ? '今天' : i === 1 ? '明天' : WEEK_NAMES[isoDay(day) - 1];
            out.push({ key: 'd' + key, title: label, items: list });
          }
        }
        const done = sortDone(items.filter(function (it) { return isDoneInRange(it, weekStartKey, todayStr); }));
        if (done.length) out.push({ key: 'done', title: '已完成', items: done });
      } else if (active.kind === 'tag') {
        const open = sortOpen(items.filter(function (it) { return !it.done && (it.tags || []).indexOf(active.tag) >= 0; }));
        const done = sortDone(items.filter(function (it) { return it.done && (it.tags || []).indexOf(active.tag) >= 0; }));
        out.push({ key: 'open', title: '未完成', items: open });
        out.push({ key: 'done', title: '已完成', items: done });
      }
      return out;
    }

    function submit() {
      const value = draft.trim();
      if (!value) return;
      const payload = { title: value, date: todayStr };
      if (active.kind === 'tag') payload.tags = [active.tag];
      setDraft('');
      props.onAdd(payload);
    }

    const list = groups();
    const titleText = active.kind === 'today' ? '今天' : active.kind === 'week' ? '最近7天' : active.kind === 'tag' ? active.tag : active.kind === 'trash' ? '回收站' : '摘要';

    function trashPane() {
      return h('div', { style: { display: 'flex', flex: 1, minHeight: 0 } },
        h('div', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' } },
          h('div', { style: S.tvList },
            trashSorted.length === 0
              ? h('div', { style: { color: SUB, padding: 16 } }, '回收站是空的')
              : trashSorted.map(function (item) {
                const selected = props.detail && props.detail.id === item.id;
                return h('div', {
                  key: item.id,
                  style: Object.assign({}, S.taskRow, selected ? { background: '#F0F1F3' } : null),
                  onClick: function () { props.onOpen(item); },
                  onContextMenu: function (event) {
                    event.preventDefault();
                    event.stopPropagation();
                    setCtx({
                      item: item,
                      x: Math.min(event.clientX, window.innerWidth - 170),
                      y: Math.min(event.clientY, window.innerHeight - 120),
                    });
                  },
                },
                  h('div', { style: S.rowMain },
                    h('div', { style: Object.assign({}, S.rowTitle, { color: '#6B7280' }) }, item.title),
                    h('div', { style: S.rowMeta },
                      h('span', { style: { color: SUB, fontSize: 12 } },
                        '删除于 ' + (item.deletedAt ? new Date(item.deletedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''))
                    )
                  )
                );
              })
          )
        ),
        props.detail && props.detail.deleted ? h('div', { style: S.trashDetailPane },
          h(DetailPanel, {
            key: props.detail.id,
            item: props.detail,
            tags: tags,
            inline: true,
            onToggle: props.onToggle,
            onUpdate: props.onUpdate,
            onRemove: props.onRemove,
            onClose: props.onCloseDetail,
          })
        ) : null
      );
    }

    return h('div', { style: S.tvRoot },
      h('div', { style: S.tvSide },
        h('div', {
          style: Object.assign({}, S.tvNavItem, active.kind === 'today' ? S.tvNavItemOn : null),
          onClick: function () { setActive({ kind: 'today' }); },
        }, h('span', null, '今天'), h('span', { style: S.tvNavCount }, openCount('today'))),
        h('div', {
          style: Object.assign({}, S.tvNavItem, active.kind === 'week' ? S.tvNavItemOn : null),
          onClick: function () { setActive({ kind: 'week' }); },
        }, h('span', null, '最近7天'), h('span', { style: S.tvNavCount }, openCount('week'))),
        h('div', {
          style: Object.assign({}, S.tvNavItem, active.kind === 'summary' ? S.tvNavItemOn : null),
          onClick: function () { setActive({ kind: 'summary' }); },
        }, h('span', null, '摘要')),
        h('div', { style: S.tvSideLabel },
          h('span', null, '标签'),
          h('span', {
            style: S.tvAddTagBtn,
            title: '添加标签',
            onClick: function () { setTagDialog({ mode: 'add', value: '' }); },
          }, '+')
        ),
        tags.map(function (tag) {
          const on = active.kind === 'tag' && active.tag === tag;
          return h('div', {
            key: tag,
            style: Object.assign({}, S.tvTagRow, on ? S.tvTagRowOn : null),
            onClick: function () { setActive({ kind: 'tag', tag: tag }); },
            onContextMenu: function (event) {
              event.preventDefault();
              event.stopPropagation();
              setTagMenu({
                tag: tag,
                x: Math.min(event.clientX, window.innerWidth - 160),
                y: Math.min(event.clientY, window.innerHeight - 160),
              });
            },
          },
            h(TagIcon, { size: 14, color: on ? BLUE : '#8A9099' }),
            h('span', { style: S.tvTagName }, tag),
            h('span', { style: S.tvNavCount }, openCount('tag', tag))
          );
        }),
        h('div', { style: S.tvSideDivider }),
        h('div', {
          style: Object.assign({}, S.tvNavItem, active.kind === 'trash' ? S.tvNavItemOn : null),
          onClick: function () { setActive({ kind: 'trash' }); },
        }, h('span', null, '回收站'), h('span', { style: S.tvNavCount }, props.trash.length))
      ),
      h('div', { style: S.tvMain },
        h('div', { style: S.tvHead },
          h('div', { style: S.tvTitle }, titleText),
          isTrash ? h('div', {
            style: S.tvClearBtn,
            onMouseEnter: function (event) { event.currentTarget.style.background = '#F0F1F3'; },
            onMouseLeave: function (event) { event.currentTarget.style.background = 'transparent'; },
            onClick: function () { props.onPurgeAll(); },
          }, '清空回收站') : null
        ),
        (active.kind !== 'summary' && !isTrash) ? h('div', { style: S.tvAddWrap },
          h('input', {
            value: draft,
            placeholder: active.kind === 'tag' ? '+ #' + active.tag : '+ 添加任务',
            onChange: function (event) { setDraft(event.target.value); },
            onKeyDown: function (event) { if (event.key === 'Enter') submit(); },
            style: S.tvAddInput,
          })
        ) : null,
        isTrash
          ? trashPane()
          : active.kind === 'summary'
          ? h(SummaryView, { items: items, tags: tags, today: today, defaultRange: props.summaryRange })
          : h('div', { style: S.tvList },
            list.map(function (group) {
              const isCollapsed = collapsed[group.key] === true;
              return h('div', { key: group.key },
                h('div', {
                  style: S.tvGroupHead,
                  onClick: function () {
                    setCollapsed(function (prev) {
                      const next = Object.assign({}, prev);
                      next[group.key] = !prev[group.key];
                      return next;
                    });
                  },
                },
                  h('span', { style: { width: 12, display: 'inline-block' } }, isCollapsed ? '▸' : '▾'),
                  h('span', null, group.title),
                  h('span', { style: S.tvGroupCount }, group.items.length)
                ),
                isCollapsed ? null : h('div', { style: S.tvGroupBody },
                  group.items.map(function (item) {
                    return h(TaskRow, { key: item.id, item: item, onToggle: props.onToggle, onOpen: props.onOpen });
                  })
                )
              );
            })
          )
      ),
      ctx ? h('div', {
        'data-trashmenu': '1',
        style: Object.assign({}, S.ctxMenu, { left: ctx.x, top: ctx.y }),
      },
        h('div', {
          style: S.ctxItem,
          onClick: function () { props.onRestore(ctx.item); setCtx(null); },
        }, h(UndoIcon, { size: 15, color: '#6B7280' }), h('span', null, '恢复')),
        h('div', {
          style: Object.assign({}, S.ctxItem, S.ctxDanger),
          onClick: function () { props.onPurge(ctx.item); setCtx(null); },
        }, h(TrashIcon, { size: 15, color: RED }), h('span', null, '永久删除'))
      ) : null,
      tagMenu ? h('div', {
        'data-tagmenu': '1',
        style: Object.assign({}, S.ctxMenu, { left: tagMenu.x, top: tagMenu.y }),
      },
        h('div', {
          style: S.ctxItem,
          onClick: function () { setTagDialog({ mode: 'rename', tag: tagMenu.tag, value: tagMenu.tag }); setTagMenu(null); },
        }, h('span', null, '重命名')),
        h('div', {
          style: S.ctxItem,
          onClick: function () { props.onTagAction('pinTag', { name: tagMenu.tag }); setTagMenu(null); },
        }, h('span', null, '置顶')),
        h('div', {
          style: Object.assign({}, S.ctxItem, S.ctxDanger),
          onClick: function () { setTagDialog({ mode: 'delete', tag: tagMenu.tag }); setTagMenu(null); },
        }, h('span', null, '删除'))
      ) : null,
      tagDialog ? h('div', {
        style: S.dialogMask,
        onClick: function (event) { if (event.target === event.currentTarget) setTagDialog(null); },
      },
        h('div', { style: S.dialog },
          tagDialog.mode === 'delete'
            ? h('div', null,
              h('div', { style: S.dialogTitle }, '删除标签「' + tagDialog.tag + '」？'),
              h('div', { style: S.dialogText }, '此标签将从所有任务中移除，任务本身不会被删除。'),
              h('div', { style: S.dialogFoot },
                h('button', {
                  style: S.dialogBtn,
                  onClick: function () {
                    props.onTagAction('deleteTag', { name: tagDialog.tag });
                    if (active.kind === 'tag' && active.tag === tagDialog.tag) setActive({ kind: 'today' });
                    setTagDialog(null);
                  },
                }, '确定'),
                h('button', { style: S.btnGhost, onClick: function () { setTagDialog(null); } }, '关闭')
              )
            )
            : h('div', null,
              h('div', { style: S.dialogTitle }, tagDialog.mode === 'add' ? '添加标签' : '重命名标签'),
              h('input', {
                autoFocus: true,
                value: tagDialog.value,
                placeholder: '标签名称',
                onChange: function (event) { setTagDialog(Object.assign({}, tagDialog, { value: event.target.value })); },
                onKeyDown: function (event) {
                  if (event.key === 'Enter') submitTag();
                  else if (event.key === 'Escape') setTagDialog(null);
                },
                style: S.dialogInput,
              }),
              h('div', { style: S.dialogFoot },
                h('button', { style: S.dialogBtn, onClick: submitTag }, '保存'),
                h('button', { style: S.btnGhost, onClick: function () { setTagDialog(null); } }, '取消')
              )
            )
        )
      ) : null
    );
  }

  const SUMMARY_TIME_OPTIONS = [
    ['today', '今天'], ['tomorrow', '明天'], ['yesterday', '昨天'],
    ['thisWeek', '本周'], ['nextWeek', '下周'], ['lastWeek', '上周'],
    ['thisMonth', '本月'], ['lastMonth', '上月'], ['custom', '自定义'],
  ];

  function summaryRange(kind, customFrom, customTo, today) {
    const base = startOfDay(today);
    const mondayOffset = (base.getDay() + 6) % 7;
    const monday = addDays(base, -mondayOffset);
    if (kind === 'today') return { from: base, to: base, label: '今天' };
    if (kind === 'tomorrow') { const d = addDays(base, 1); return { from: d, to: d, label: '明天' }; }
    if (kind === 'yesterday') { const d = addDays(base, -1); return { from: d, to: d, label: '昨天' }; }
    if (kind === 'thisWeek') return { from: monday, to: addDays(monday, 6), label: '本周' };
    if (kind === 'nextWeek') return { from: addDays(monday, 7), to: addDays(monday, 13), label: '下周' };
    if (kind === 'lastWeek') return { from: addDays(monday, -7), to: addDays(monday, -1), label: '上周' };
    if (kind === 'thisMonth') return { from: new Date(base.getFullYear(), base.getMonth(), 1), to: new Date(base.getFullYear(), base.getMonth() + 1, 0), label: '本月' };
    if (kind === 'lastMonth') return { from: new Date(base.getFullYear(), base.getMonth() - 1, 1), to: new Date(base.getFullYear(), base.getMonth(), 0), label: '上月' };
    return { from: parseKey(customFrom), to: parseKey(customTo), label: '自定义' };
  }

  function SummaryView(props) {
    const items = props.items;
    const today = props.today;
    const saved = readUi().summary || {};
    const [timeKind, setTimeKind] = useState(saved.timeKind || props.defaultRange || 'thisWeek');
    const [customFrom, setCustomFrom] = useState(saved.customFrom || dateKey(today));
    const [customTo, setCustomTo] = useState(saved.customTo || dateKey(addDays(today, 6)));
    const [tagMode, setTagMode] = useState(saved.tagMode || 'all');
    const [tagSome, setTagSome] = useState(Array.isArray(saved.tagSome) ? saved.tagSome : []);
    const [statusDone, setStatusDone] = useState(saved.statusDone !== false);
    const [statusUndone, setStatusUndone] = useState(saved.statusUndone !== false);
    const [openFilter, setOpenFilter] = useState(null);

    useEffect(function () {
      writeUi({
        summary: {
          timeKind: timeKind,
          customFrom: customFrom,
          customTo: customTo,
          tagMode: tagMode,
          tagSome: tagSome,
          statusDone: statusDone,
          statusUndone: statusUndone,
        },
      });
    }, [timeKind, customFrom, customTo, tagMode, tagSome, statusDone, statusUndone]);

    useEffect(function () {
      if (!openFilter) return undefined;
      function onDown(event) {
        const target = event.target;
        if (target && target.closest && target.closest('[data-fpop]')) return;
        setOpenFilter(null);
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () { window.removeEventListener('pointerdown', onDown, true); };
    }, [openFilter]);

    const range = summaryRange(timeKind, customFrom, customTo, today);
    const localRangeLabel = (timeKind === 'today' || timeKind === 'tomorrow' || timeKind === 'yesterday')
      ? range.label
      : range.label + ' ' + (range.from.getMonth() + 1) + '月' + range.from.getDate() + '日 - ' + (range.to.getMonth() + 1) + '月' + range.to.getDate() + '日';

    // One rule set only: the host owns the counting (doneAt for completed, date for
    // unfinished) so this view and the calendar_summary tool can never disagree.
    const [summary, setSummary] = useState(null);
    const [summaryError, setSummaryError] = useState(null);

    useEffect(function () {
      let alive = true;
      const status = statusDone && statusUndone ? 'all' : statusDone ? 'done' : statusUndone ? 'undone' : 'none';
      if (status === 'none') {
        setSummary({ doneCount: 0, undoneCount: 0, doneItems: [], undoneItems: [], rangeLabel: localRangeLabel });
        setSummaryError(null);
        return function () { alive = false; };
      }
      fetch('/calendar-lite/summary', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          range: timeKind,
          from: customFrom,
          to: customTo,
          tagMode: tagMode,
          tags: tagSome,
          status: status,
        }),
      })
        .then(function (res) { return res.json(); })
        .then(function (data) {
          if (!alive) return;
          if (!data || data.ok !== true) {
            setSummaryError('摘要加载失败，请刷新重试');
            return;
          }
          setSummaryError(null);
          setSummary(data);
        })
        .catch(function () {
          if (alive) setSummaryError('摘要加载失败，请刷新重试');
        });
      return function () { alive = false; };
    }, [timeKind, customFrom, customTo, tagMode, tagSome, statusDone, statusUndone, items]);

    const doneList = summary && Array.isArray(summary.doneItems) ? summary.doneItems : [];
    const undoneList = summary && Array.isArray(summary.undoneItems) ? summary.undoneItems : [];
    const doneCount = summary && typeof summary.doneCount === 'number' ? summary.doneCount : doneList.length;
    const undoneCount = summary && typeof summary.undoneCount === 'number' ? summary.undoneCount : undoneList.length;
    const rangeLabel = (summary && summary.rangeLabel) || localRangeLabel;

    const tagText = tagMode === 'all' ? '所有标签' : tagMode === 'has' ? '有标签' : tagMode === 'none' ? '无标签' : (tagSome.length ? tagSome.join('、') : '选择标签');
    const statusText = statusDone && statusUndone ? '所有状态' : statusDone ? '已完成' : statusUndone ? '未完成' : '未选择状态';

    function button(key, text) {
      return h('div', { style: { position: 'relative' }, 'data-fpop': '1' },
        h('div', {
          style: Object.assign({}, S.sumBtn, openFilter === key ? S.sumBtnOn : null),
          onClick: function () { setOpenFilter(openFilter === key ? null : key); },
        }, text, h('span', { style: S.sumCaret }, '▾')),
        openFilter === key ? h('div', { style: S.fPop },
          key === 'time' ? h('div', null,
            SUMMARY_TIME_OPTIONS.map(function (opt) {
              const on = timeKind === opt[0];
              return h('div', {
                key: opt[0],
                style: Object.assign({}, S.fItem, on ? S.fItemOn : null),
                onClick: function () {
                  setTimeKind(opt[0]);
                  if (opt[0] !== 'custom') setOpenFilter(null);
                },
              }, on ? '✓ ' : '', opt[1]);
            }),
            timeKind === 'custom' ? h('div', { style: S.fDateRow },
              h('input', { type: 'date', value: customFrom, onChange: function (e) { setCustomFrom(e.target.value); }, style: S.fDate }),
              h('input', { type: 'date', value: customTo, onChange: function (e) { setCustomTo(e.target.value); }, style: S.fDate })
            ) : null
          ) : null,
          key === 'tag' ? h('div', null,
            [['all', '所有标签'], ['has', '有标签'], ['none', '无标签']].map(function (opt) {
              const on = tagMode === opt[0];
              return h('div', {
                key: opt[0],
                style: Object.assign({}, S.fItem, on ? S.fItemOn : null),
                onClick: function () { setTagMode(opt[0]); setTagSome([]); },
              }, on ? '✓ ' : '', opt[1]);
            }),
            h('div', { style: S.fDivider }),
            props.tags.map(function (tag) {
              const on = tagMode === 'some' && tagSome.indexOf(tag) >= 0;
              return h('div', {
                key: tag,
                style: Object.assign({}, S.fItem, on ? S.fItemOn : null),
                onClick: function () {
                  const next = on ? tagSome.filter(function (t) { return t !== tag; }) : tagSome.concat(tag);
                  setTagSome(next);
                  setTagMode(next.length ? 'some' : 'all');
                },
              }, on ? '✓ ' : '', tag);
            }),
            h('div', { style: S.fFoot },
              h('button', { style: S.btn, onClick: function () { setOpenFilter(null); } }, '确定'),
              h('button', { style: S.btnGhost, onClick: function () { setOpenFilter(null); } }, '取消')
            )
          ) : null,
          key === 'status' ? h('div', null,
            h('div', {
              style: Object.assign({}, S.fItem, statusDone ? S.fItemOn : null),
              onClick: function () { setStatusDone(!statusDone); },
            }, statusDone ? '✓ ' : '', '已完成'),
            h('div', {
              style: Object.assign({}, S.fItem, statusUndone ? S.fItemOn : null),
              onClick: function () { setStatusUndone(!statusUndone); },
            }, statusUndone ? '✓ ' : '', '未完成')
          ) : null
        ) : null
      );
    }

    return h('div', { style: S.sumWrap },
      h('div', { style: S.sumBar },
        button('time', rangeLabel),
        button('tag', tagText),
        button('status', statusText)
      ),
      h('div', { style: S.sumList },
        h('div', { style: S.sumRangeTitle }, rangeLabel),
        summaryError ? h('div', { style: { color: RED, padding: '8px 0' } }, summaryError) : null,
        doneCount ? h('div', null,
          h('div', { style: S.sumGroupTitle }, '已完成 ', h('span', { style: S.tvNavCount }, doneCount)),
          doneList.map(function (it) {
            return h('div', { key: it.id, style: S.sumItem },
              '· ' + it.title,
              it.done && (it.doneDate || it.doneAt)
                ? h('span', { style: { color: SUB, fontSize: 12, marginLeft: 8 } }, '完成于 ' + (it.doneDate || String(it.doneAt).slice(0, 10)))
                : null
            );
          })
        ) : null,
        undoneCount ? h('div', null,
          h('div', { style: S.sumGroupTitle }, '未完成 ', h('span', { style: S.tvNavCount }, undoneCount)),
          undoneList.map(function (it) {
            return h('div', { key: it.id, style: S.sumItem },
              '· ' + it.title,
              h('span', { style: { color: SUB, fontSize: 12, marginLeft: 8 } }, relLabel(it.date).text)
            );
          })
        ) : null,
        (!doneCount && !undoneCount) ? h('div', { style: { color: SUB, padding: '16px 0' } }, '这个范围内没有任务') : null
      )
    );
  }

  const SEARCH_HISTORY_KEY = 'dsh-calendar-lite.search.history';

  function readSearchHistory() {
    try {
      const raw = window.localStorage.getItem(SEARCH_HISTORY_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.slice(0, 10) : [];
    } catch (error) {
      return [];
    }
  }

  function addSearchHistory(query) {
    try {
      const list = readSearchHistory().filter(function (item) { return item !== query; });
      list.unshift(query);
      window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list.slice(0, 10)));
    } catch (error) {
      /* ignore */
    }
  }

  function clearSearchHistory() {
    try {
      window.localStorage.removeItem(SEARCH_HISTORY_KEY);
    } catch (error) {
      /* ignore */
    }
  }

  function searchItems(items, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const hit = items.filter(function (item) {
      return String(item.title || '').toLowerCase().indexOf(q) >= 0
        || String(item.note || '').toLowerCase().indexOf(q) >= 0;
    });
    return hit.sort(function (a, b) {
      if (a.done !== b.done) return a.done ? 1 : -1;
      return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
    });
  }

  function highlightText(text, query) {
    const q = String(query || '').trim();
    const source = String(text || '');
    if (!q) return source;
    const index = source.toLowerCase().indexOf(q.toLowerCase());
    if (index < 0) return source;
    return [
      source.slice(0, index),
      h('mark', { key: 'hl', style: S.mark }, source.slice(index, index + q.length)),
      source.slice(index + q.length),
    ];
  }

  function SearchRow(props) {
    const item = props.item;
    const rel = relLabel(item.date);
    return h('div', {
      style: Object.assign({}, S.searchRow, props.selected ? { background: '#F0F1F3' } : null),
      onMouseEnter: function (event) {
        if (!props.selected) event.currentTarget.style.background = '#F7F8FA';
      },
      onMouseLeave: function (event) {
        event.currentTarget.style.background = props.selected ? '#F0F1F3' : 'transparent';
      },
      onClick: function () { props.onOpen(item); },
    },
      item.done
        ? h('div', { style: S.rowCheckOn }, '✓')
        : h('div', { style: S.rowCheck }),
      h('div', { style: S.searchRowMain },
        h('div', { style: Object.assign({}, S.searchRowTitle, item.done ? S.searchRowTitleDone : null) }, highlightText(item.title, props.query)),
        h('div', { style: S.searchRowMeta },
          (item.tags || []).map(function (tag) {
            return h('span', { key: tag, style: S.rowTag }, '#' + tag);
          }),
          h('span', { style: { color: rel.color, fontSize: 12 } }, rel.text)
        )
      )
    );
  }

  function SearchOverlay(props) {
    const items = props.items;
    const [query, setQuery] = useState('');
    const [pos, setPos] = useState(null);
    const [history, setHistory] = useState(readSearchHistory);
    const cardRef = useRef(null);
    const dragRef = useRef(null);
    const movedRef = useRef(false);
    const inputRef = useRef(null);

    useEffect(function () {
      if (inputRef.current) inputRef.current.focus();
    }, []);

    useEffect(function () {
      function onMove(event) {
        const drag = dragRef.current;
        if (!drag) return;
        if (!drag.moved) {
          if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) < 4) return;
          drag.moved = true;
        }
        setPos({ x: event.clientX - drag.dx, y: event.clientY - drag.dy });
      }
      function onUp() {
        movedRef.current = !!(dragRef.current && dragRef.current.moved);
        dragRef.current = null;
      }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return function () {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
    }, []);

    useEffect(function () {
      function onDown(event) {
        const target = event.target;
        if (target && target.closest && target.closest('[data-searchoverlay]')) return;
        props.onClose();
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () { window.removeEventListener('pointerdown', onDown, true); };
    }, []);

    function onCardDown(event) {
      if (event.target.closest('input')) return;
      if (event.target.closest('[data-clickable]')) return;
      const rect = cardRef.current.getBoundingClientRect();
      dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, startX: event.clientX, startY: event.clientY, moved: false };
    }

    function remember() {
      const value = query.trim();
      if (!value) return;
      addSearchHistory(value);
      setHistory(readSearchHistory());
      props.onQuery(value);
    }

    function expand() {
      const value = query.trim();
      if (!value) return;
      remember();
      props.onExpand(value);
    }

    const results = searchItems(items, query);
    const shown = results.slice(0, 5);
    const defaultLeft = Math.max(8, Math.round((window.innerWidth - 540) / 2));

    return h('div', {
      ref: cardRef,
      'data-searchoverlay': '1',
      style: Object.assign({}, S.searchOverlay, pos ? { left: pos.x, top: pos.y } : { left: defaultLeft, top: 80 }),
      onPointerDown: onCardDown,
    },
      h('div', { style: S.searchHead },
        h(SearchIcon, { size: 16 }),
        h('input', {
          ref: inputRef,
          value: query,
          placeholder: '搜索',
          onChange: function (event) { setQuery(event.target.value); },
          onKeyDown: function (event) {
            if (event.key === 'Enter') expand();
            else if (event.key === 'Escape') props.onClose();
          },
          style: S.searchInput,
        }),
        h('div', { style: S.searchClose, 'data-clickable': '1', onClick: props.onClose }, '×')
      ),
      h('div', { style: S.searchBody },
        query.trim()
          ? h('div', null,
            shown.map(function (item) {
              return h(SearchRow, {
                key: item.id,
                item: item,
                query: query,
                onOpen: function (target) {
                  if (movedRef.current) {
                    movedRef.current = false;
                    return;
                  }
                  remember();
                  props.onOpen(target, query);
                },
              });
            }),
            results.length > 5 ? h('div', {
              style: S.searchMore,
              'data-clickable': '1',
              onClick: expand,
            }, '查看更多') : null,
            results.length === 0 ? h('div', { style: S.searchEmpty }, '没有匹配的任务') : null
          )
          : h('div', null,
            history.length
              ? h('div', null,
                history.map(function (item) {
                  return h('div', {
                    key: item,
                    style: S.searchHistoryRow,
                    'data-clickable': '1',
                    onMouseEnter: function (event) { event.currentTarget.style.background = '#F7F8FA'; },
                    onMouseLeave: function (event) { event.currentTarget.style.background = 'transparent'; },
                    onClick: function () { setQuery(item); },
                  }, item);
                }),
                h('div', {
                  style: S.searchClear,
                  'data-clickable': '1',
                  onClick: function () { clearSearchHistory(); setHistory([]); },
                }, '清除历史记录')
              )
              : h('div', { style: S.searchEmpty }, '输入关键词搜索任务')
          )
      )
    );
  }

  function SearchView(props) {
    const query = props.query;
    const [collapsed, setCollapsed] = useState({});
    const results = searchItems(props.items, query);
    const undone = results.filter(function (item) { return !item.done; });
    const done = results.filter(function (item) { return item.done; });

    function groupHead(key, title, count) {
      const isCollapsed = collapsed[key] === true;
      return h('div', {
        style: S.tvGroupHead,
        onClick: function () {
          setCollapsed(function (prev) {
            const next = Object.assign({}, prev);
            next[key] = !prev[key];
            return next;
          });
        },
      },
        h('span', { style: { width: 12, display: 'inline-block' } }, isCollapsed ? '▸' : '▾'),
        h('span', null, title),
        h('span', { style: S.tvGroupCount }, count)
      );
    }

    return h('div', { style: S.searchView },
      h('div', { style: S.searchListPane },
        h('div', { style: S.tvHead },
          h('div', { style: S.tvTitle }, '搜索「' + query + '」'),
          h('span', { style: { color: SUB, fontSize: 12 } }, results.length + ' 条结果')
        ),
        h('div', { style: S.tvList },
          undone.length ? h('div', null,
            groupHead('undone', '未完成', undone.length),
            collapsed.undone ? null : undone.map(function (item) {
              return h(SearchRow, {
                key: item.id,
                item: item,
                query: query,
                selected: !!(props.detail && props.detail.id === item.id),
                onOpen: props.onOpen,
              });
            })
          ) : null,
          done.length ? h('div', null,
            groupHead('done', '已完成', done.length),
            collapsed.done ? null : done.map(function (item) {
              return h(SearchRow, {
                key: item.id,
                item: item,
                query: query,
                selected: !!(props.detail && props.detail.id === item.id),
                onOpen: props.onOpen,
              });
            })
          ) : null,
          results.length === 0 ? h('div', { style: { color: SUB, padding: 16 } }, '没有匹配的任务') : null
        )
      ),
      props.detail ? h('div', { style: S.searchDetailPane },
        h(DetailPanel, {
          key: props.detail.id,
          item: props.detail,
          tags: props.tags,
          inline: true,
          onToggle: props.onToggle,
          onUpdate: props.onUpdate,
          onRemove: props.onRemove,
          onClose: props.onClose,
        })
      ) : null
    );
  }

  function DayPanel(props) {
    const items = props.items;
    return h('div', {
      'data-daypanel': '1',
      style: Object.assign({}, S.dayPanel, { width: props.width || 280, left: props.x, top: props.y }),
    },
      h('div', { style: S.dayPanelTitle }, relLabel(props.date).text),
      h('div', { style: S.dayPanelList },
        items.map(function (item) {
          return h('div', {
            key: item.id,
            style: Object.assign({}, S.dayPanelBar, item.done ? S.barDone : null),
            onPointerDown: function (event) {
              if (event.button !== 0) return;
              props.onDragStart(item, event);
            },
          }, item.title);
        })
      )
    );
  }

  function TodayBadge(props) {
    return h(
      'svg',
      { width: 22, height: 22, viewBox: '0 0 22 22', style: { display: 'inline-block', verticalAlign: 'middle', flex: '0 0 auto' } },
      h('circle', { cx: 11, cy: 11, r: 11, fill: '#2D3036' }),
      h(
        'text',
        { x: 11, y: 15.5, textAnchor: 'middle', fill: '#fff', fontSize: 12, fontWeight: 600 },
        String(props.day),
      ),
    );
  }

  function FestivalPanel(props) {
    const day = parseKey(props.date);
    const weekday = WEEK_NAMES[isoDay(day) - 1];
    return h('div', {
      'data-festivalpanel': '1',
      style: Object.assign({}, S.festPanel, { left: props.x, top: props.y }),
    },
      h('div', { style: S.festTitle }, props.name),
      h('div', { style: S.festRow }, h('span', { style: S.festIcon }, '📅'), h('span', null, (day.getMonth() + 1) + '月' + day.getDate() + '日，' + weekday)),
      h('div', { style: S.festRow }, h('span', { style: S.festIcon }, '▦'),
        h('span', null, props.state === 1 ? '公众假期' : props.state === 0 ? '调休补班（上班）' : '民间节日')),
      h('div', { style: S.festFoot }, h('span', null, '🗓'), h('span', null, '数据来源：中国法定节假日'))
    );
  }

  function SettingsView(props) {
    const [tab, setTab] = useState('calendar');
    const settings = props.settings;
    const [didaOpen, setDidaOpen] = useState(false);
    const [didaBusy, setDidaBusy] = useState('');
    const [didaError, setDidaError] = useState('');
    const [didaCandidates, setDidaCandidates] = useState([]);
    const [didaResult, setDidaResult] = useState(null);
    const didaFileRef = useRef(null);

    async function didaScan(payload) {
      setDidaBusy('scan');
      setDidaError('');
      setDidaResult(null);
      setDidaOpen(true);
      try {
        const data = await apiPost('/dida-scan', payload || {});
        if (!data || data.ok !== true) throw new Error((data && data.error) || '扫描失败');
        setDidaCandidates(Array.isArray(data.candidates) ? data.candidates : []);
      } catch (e) {
        setDidaCandidates([]);
        setDidaError(String((e && e.message) || e));
      } finally {
        setDidaBusy('');
      }
    }

    async function didaImport(candidate) {
      setDidaBusy('import');
      setDidaError('');
      try {
        const payload = candidate.token ? { token: candidate.token } : { path: candidate.path };
        const data = await apiPost('/dida-import', payload);
        if (!data || data.ok !== true) throw new Error((data && data.error) || '导入失败');
        setDidaResult(data);
        if (typeof props.onImported === 'function') props.onImported();
      } catch (e) {
        setDidaError(String((e && e.message) || e));
      } finally {
        setDidaBusy('');
      }
    }

    function didaPickFile(event) {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function () {
        const text = String(reader.result || '');
        const idx = text.indexOf(',');
        didaScan({ dataB64: idx >= 0 ? text.slice(idx + 1) : '', name: file.name });
      };
      reader.onerror = function () { setDidaError('读取文件失败'); };
      reader.readAsDataURL(file);
    }

    function didaModal() {
      if (!didaOpen) return null;
      const overlay = { position: 'fixed', inset: 0, background: 'rgba(20,22,26,.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 };
      const card = { width: 560, maxWidth: '92vw', maxHeight: '82vh', overflow: 'auto', background: '#fff', borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,.25)', padding: '18px 20px', color: '#2D3036', fontSize: 13, lineHeight: 1.6 };
      const primary = { background: '#2D3036', color: '#fff', border: 'none', borderRadius: 6, padding: '6px 14px', cursor: 'pointer', fontSize: 13 };
      const ghost = { background: 'transparent', color: '#2D3036', border: '1px solid #D5D9DF', borderRadius: 6, padding: '6px 14px', cursor: 'pointer', fontSize: 13 };
      const close = function () {
        if (didaBusy) return;
        setDidaOpen(false);
        setDidaError('');
        setDidaResult(null);
      };
      let body;
      if (didaError) {
        body = h('div', null,
          h('div', { style: { color: '#C0392B', whiteSpace: 'pre-wrap' } }, didaError),
          h('div', { style: { marginTop: 14, textAlign: 'right' } }, h('button', { style: ghost, onClick: close }, '关闭'))
        );
      } else if (didaResult) {
        const r = didaResult;
        const added = Number(r.inserted) || 0;
        const skippedAlready = (r.skipped && Number(r.skipped.already)) || 0;
        body = h('div', null,
          h('div', { style: { fontWeight: 600, marginBottom: 6 } }, added > 0 ? '导入完成' : '没有新任务可导入'),
          added > 0
            ? h('div', null, '已导入 ' + String(added) + ' 条任务（已完成 ' + String(r.done) + ' / 未完成 ' + String(r.undone) + '）。')
            : h('div', null, '滴答库里的任务已经全部在这里了' + (skippedAlready ? '（已存在 ' + String(skippedAlready) + ' 条）' : '') + '。'),
          (r.skipped && (r.skipped.already || 0) > 0) ? h('div', { style: { color: '#6B7280' } }, '已存在而跳过的：' + String(r.skipped.already) + ' 条') : null,
          r.backupPath ? h('div', { style: { color: '#6B7280', wordBreak: 'break-all', marginTop: 4 } }, '已备份原数据库：' + r.backupPath) : null,
          h('div', { style: { marginTop: 14, textAlign: 'right' } }, h('button', { style: primary, onClick: close }, '知道了'))
        );
      } else if (didaBusy === 'import') {
        body = h('div', { style: { padding: '10px 0' } }, '正在导入，请稍候…');
      } else if (didaBusy === 'scan') {
        body = h('div', { style: { padding: '10px 0' } }, '正在查找滴答数据库…');
      } else if (!didaCandidates.length) {
        body = h('div', null,
          h('div', null, '没有在这台电脑上找到滴答清单的数据库。'),
          h('div', { style: { color: '#6B7280', marginTop: 4 } }, '请确认已安装滴答清单电脑版并登录过；也可以手动选择 TickTick.db 文件。'),
          h('div', { style: { marginTop: 14, display: 'flex', gap: 8, justifyContent: 'flex-end' } },
            h('button', { style: ghost, onClick: close }, '关闭'),
            h('button', { style: ghost, onClick: function () { if (didaFileRef.current) didaFileRef.current.click(); } }, '选择 TickTick.db 文件…'),
            h('button', { style: primary, onClick: function () { didaScan({}); } }, '重新扫描')
          )
        );
      } else {
        body = h('div', null,
          h('div', { style: { color: '#6B7280' } }, '找到滴答清单数据库，确认要导入吗？'),
          didaCandidates.map(function (c, i) {
            const already = Number(c.already) || 0;
            const willImport = typeof c.willImport === 'number' ? c.willImport : Math.max(0, (Number(c.tasks) || 0) - already);
            const newDone = c.newDone != null ? c.newDone : willImport;
            const newUndone = c.newUndone != null ? c.newUndone : 0;
            return h('div', { key: c.token || c.path || String(i), style: { border: '1px solid #E3E6EA', borderRadius: 8, padding: '10px 12px', marginTop: 8 } },
              h('div', { style: { fontWeight: 600, wordBreak: 'break-all' } }, c.name || c.path),
              c.name ? h('div', { style: { color: '#6B7280', fontSize: 12, wordBreak: 'break-all' } }, c.path) : null,
              h('div', { style: { marginTop: 4 } }, '滴答库里共 ' + String(c.tasks) + ' 条任务（已完成 ' + String(c.done) + ' / 未完成 ' + String(c.undone) + '）'),
              already > 0 ? h('div', { style: { color: '#6B7280' } }, '其中已导入过 ' + String(already) + ' 条（会跳过）') : null,
              willImport > 0
                ? h('div', { style: { marginTop: 2, fontWeight: 600 } }, '本次将新增 ' + String(willImport) + ' 条（已完成 ' + String(newDone) + ' / 未完成 ' + String(newUndone) + '）')
                : h('div', { style: { marginTop: 2, color: '#6B7280' } }, '已全部导入，没有新任务需要导入'),
              h('div', { style: { marginTop: 8 } },
                willImport > 0
                  ? h('button', { style: primary, disabled: !!didaBusy, onClick: function () { didaImport(c); } }, didaBusy === 'import' ? '导入中…' : '开始导入')
                  : h('button', { style: Object.assign({}, primary, { opacity: .45, cursor: 'default' }), disabled: true }, '已全部导入')
              )
            );
          }),
          h('div', { style: { marginTop: 14, display: 'flex', gap: 8, justifyContent: 'flex-end' } },
            h('button', { style: ghost, onClick: close, disabled: !!didaBusy }, '取消'),
            h('button', { style: ghost, disabled: !!didaBusy, onClick: function () { didaScan({}); } }, '重新扫描'),
            h('button', { style: ghost, disabled: !!didaBusy, onClick: function () { if (didaFileRef.current) didaFileRef.current.click(); } }, '选择其他文件…')
          )
        );
      }
      return h('div', { style: overlay, onClick: function (e) { if (e.target === e.currentTarget) close(); } },
        h('div', { style: card },
          h('div', { style: { fontSize: 16, fontWeight: 600, marginBottom: 10 } }, '从滴答清单导入'),
          body,
          h('input', { ref: didaFileRef, type: 'file', accept: '.db,application/octet-stream', style: { display: 'none' }, onChange: didaPickFile })
        )
      );
    }

    function tabItem(key, label) {
      const on = tab === key;
      return h('div', {
        key: key,
        style: Object.assign({}, S.tvNavItem, on ? S.tvNavItemOn : null),
        onClick: function () { setTab(key); },
      }, h('span', null, label));
    }

    function seg(options, value, onPick) {
      return h('div', { style: S.seg },
        options.map(function (opt) {
          const on = opt[0] === value;
          return h('div', {
            key: String(opt[0]),
            style: Object.assign({}, S.segItem, on ? S.segItemOn : null),
            onClick: function () { onPick(opt[0]); },
          }, opt[1]);
        })
      );
    }

    function row(label, control, hint) {
      return h('div', { style: S.settingRow },
        h('div', { style: S.settingMain },
          h('div', { style: S.settingLabel }, label),
          hint ? h('div', { style: S.settingHint }, hint) : null
        ),
        control
      );
    }

    function toggle(value, onChange) {
      return h('div', {
        style: Object.assign({}, S.switchBox, value ? S.switchBoxOn : null),
        onClick: function () { onChange(!value); },
      }, h('div', { style: Object.assign({}, S.switchKnob, value ? S.switchKnobOn : null) }));
    }

    const calendarPane = h('div', { style: S.settingsPane },
      row('每周起始日', seg([[1, '周一'], [0, '周日']], settings.weekStart, function (value) { props.onChange({ weekStart: value }); })),
      row('显示农历', toggle(settings.lunar, function (value) { props.onChange({ lunar: value }); }), '在日期格的右上角显示农历日'),
      row('隐藏其他月份的日期', toggle(settings.hideOtherMonths, function (value) { props.onChange({ hideOtherMonths: value }); }), '开启后相邻月份的日期不再显示'),
      row('显示节假日调休', toggle(settings.showHolidayBadge, function (value) { props.onChange({ showHolidayBadge: value }); }), '日期右上角的绿「休」/红「班」标记'),
      row('显示节日', toggle(settings.showFestivalBar, function (value) { props.onChange({ showFestivalBar: value }); }), '节日当天显示蓝色节日条，点击查看只读详情'),
      row('日历显示已完成任务', toggle(settings.showCompletedInCal, function (value) { props.onChange({ showCompletedInCal: value }); }), '关闭后日历格子里只显示未完成任务（任务视图与摘要不受影响）')
    );

    const tasksPane = h('div', { style: S.settingsPane },
      row('摘要默认范围', seg([['today', '今天'], ['thisWeek', '本周'], ['thisMonth', '本月']], settings.summaryRange, function (value) { props.onChange({ summaryRange: value }); })),
      row('回收站自动清理', seg([[0, '永不'], [30, '30 天'], [90, '90 天']], Number(props.dataSettings.trashRetentionDays) || 0, function (value) { props.onTrashRetention(Number(value)); }), '超过期限的回收站任务会被自动删除')
    );

    const dataPane = h('div', { style: S.settingsPane },
      row('数据位置', h('button', { style: S.btnGhost, onClick: props.onOpenDir }, '打开目录'), props.dataPath || 'SQLite 数据库位于 DSH 的 storages 目录'),
      row('从滴答清单导入', h('button', { style: S.btnGhost, disabled: !!didaBusy, onClick: function () { didaScan({}); } }, didaBusy === 'scan' ? '读取中…' : '从滴答清单导入'), '把滴答清单桌面版里的历史任务搬进来（只读滴答数据；写前自动备份）'),
      row('更新节假日数据', h('button', { style: S.btnGhost, onClick: props.onRefreshHolidays }, '更新'), '联网抓取今年与明年的节假日安排'),
      row('导出 JSON', h('button', { style: S.btnGhost, onClick: props.onExportJson }, '导出'), '包含全部任务、标签与设置'),
      row('导出 CSV', h('button', { style: S.btnGhost, onClick: props.onExportCsv }, '导出'), '可用 Excel 直接打开')
    );

    return h('div', { style: S.settingsRoot },
      h('div', { style: S.settingsSide },
        tabItem('calendar', '日历'),
        tabItem('tasks', '任务'),
        tabItem('data', '数据')
      ),
      h('div', { style: S.settingsMain },
        h('div', { style: S.tvHead }, h('div', { style: S.tvTitle }, tab === 'calendar' ? '日历' : tab === 'tasks' ? '任务' : '数据')),
        tab === 'calendar' ? calendarPane : tab === 'tasks' ? tasksPane : dataPane
      ),
      didaModal()
    );
  }

  function Placeholder(props) {
    return h('div', { style: S.empty },
      props.kind === 'tasks' ? h(CheckIcon, { size: 20 }) : h(SearchIcon, { size: 20 }),
      h('span', null, props.kind === 'tasks' ? '任务视图建设中' : '搜索视图建设中')
    );
  }

  /* ------------------------------------------------------------------- app */

  function App() {
    const [view, setView] = useState(function () { return readUi().view || 'calendar'; });
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [uiSettings, setUiSettings] = useState(readSettings);

    // Older installs kept the week-start preference only in localStorage; mirror it
    // once per page load so the host's summary window matches the UI from the start.
    const weekStartMirroredRef = useRef(false);
    useEffect(function () {
      if (weekStartMirroredRef.current) return;
      weekStartMirroredRef.current = true;
      fetch('/calendar-lite/mutate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'setSettings', settings: { weekStart: readSettings().weekStart === 0 ? 'sun' : 'mon' } }),
      }).catch(function () { /* host may still be starting up */ });
    }, []);
    const [dataSettings, setDataSettings] = useState({ trashRetentionDays: 0 });
    const [holidays, setHolidays] = useState([]);
    const [dataPath, setDataPath] = useState('');
    const [festivalPanel, setFestivalPanel] = useState(null);
    const [items, setItems] = useState([]);
    const [tags, setTags] = useState(SEED_TAGS);
    const [currentSection, setCurrentSection] = useState(MONTH_SPAN);
    const [scrolling, setScrolling] = useState(false);
    // 0 = hidden, 1 = shown, 2 = fading out (dates stay hidden while fading).
    const [monthPhase, setMonthPhase] = useState(0);
    const [addDraft, setAddDraft] = useState(null);
    const [yearPicker, setYearPicker] = useState(null);
    const [monthHover, setMonthHover] = useState(false);
    const pendingJumpRef = useRef(null);
    const [detailId, setDetailId] = useState(null);
    const [detailPos, setDetailPos] = useState(null);
    const [contextMenu, setContextMenu] = useState(null);
    const [dayPanel, setDayPanel] = useState(null);
    const dayPanelRef = useRef(null);
    dayPanelRef.current = dayPanel;
    const [tagTarget, setTagTarget] = useState(null);
    const [error, setError] = useState('');
    const errorTimerRef = useRef(null);

    function showMessage(message) {
      setError(message);
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
      errorTimerRef.current = setTimeout(function () { setError(''); }, 4000);
    }
    const scrollRef = useRef(null);
    const calendarScrollRef = useRef(readUi().scroll || 0);
    const lastClosedRef = useRef(0);
    const loadedOnceRef = useRef(false);
    const extendGuardRef = useRef(0);
    const anchorRef = useRef(null);
    const dragStateRef = useRef(null);
    const suppressClickRef = useRef(0);
    const [drag, setDrag] = useState(null);
    const sectionRefs = useRef({});

    // Section DOM nodes are keyed by year-month: month ranges grow by prepending
    // sections, so index-based refs would silently point at the wrong month.
    function sectionNode(sec) {
      return sec ? sectionRefs.current[sec.year + '-' + sec.month] || null : null;
    }
    const timerRef = useRef(null);
    const programmaticRef = useRef(false);

    const today = useMemo(function () { return startOfDay(new Date()); }, []);
    const [monthRange, setMonthRange] = useState(function () {
      return {
        from: new Date(today.getFullYear(), today.getMonth() - MONTH_SPAN, 1),
        to: new Date(today.getFullYear(), today.getMonth() + MONTH_SPAN, 1),
      };
    });
    const sections = useMemo(function () {
      return buildSections(monthRange.from, monthRange.to, uiSettings.weekStart);
    }, [monthRange, uiSettings.weekStart]);

    const range = useMemo(function () {
      const first = sections[0];
      const last = sections[sections.length - 1];
      return {
        from: dateKey(first.weeks[0][0]),
        to: dateKey(last.weeks[last.weeks.length - 1][6]),
      };
    }, [sections]);

    const todayIndex = useMemo(function () {
      for (let i = 0; i < sections.length; i += 1) {
        if (sections[i].year === today.getFullYear() && sections[i].month === today.getMonth()) return i;
      }
      return 0;
    }, [sections, today]);

    async function reload() {
      try {
        const data = await apiGet('/state');
        setItems(data.items || []);
        if (Array.isArray(data.tags) && data.tags.length) setTags(data.tags);
        if (data.settings && typeof data.settings === 'object') setDataSettings(data.settings);
        if (Array.isArray(data.holidays)) setHolidays(data.holidays);
        if (typeof data.dataPath === 'string') setDataPath(data.dataPath);
      } catch (e) {
        const text = String((e && e.message) || e);
        if (/HTTP 404|unknown|not found/i.test(text)) {
          showMessage('日历插件未加载：请在「插件」里确认已启用；若刚升级过 DSH，可能需要更新插件版本');
        } else {
          showMessage(text);
        }
      }
    }

    useEffect(function () {
      if (!loadedOnceRef.current) {
        loadedOnceRef.current = true;
        reload();
        return undefined;
      }
      // Only fetch once scrolling has actually settled — no work for months the user just flew past.
      let timer = null;
      function fire() {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        reload();
      }
      const el = scrollRef.current;
      if (el && 'onscrollend' in el) {
        el.addEventListener('scrollend', fire);
        timer = setTimeout(fire, 600);
        return function () {
          el.removeEventListener('scrollend', fire);
          if (timer) clearTimeout(timer);
        };
      }
      timer = setTimeout(fire, 300);
      return function () { if (timer) clearTimeout(timer); };
    }, [range.from, range.to]);

    // Search is a transient destination: leaving from it should land back on the calendar.
    useEffect(function () { writeUi({ view: view === 'search' ? 'calendar' : view }); }, [view]);

    const restoringRef = useRef(false);
    // Restore the saved scroll offset once per view entry, not on every sections
    // change (month-range extension must keep the user's position).
    const didRestoreRef = useRef(false);

    useEffect(function () {
      didRestoreRef.current = false;
    }, [view]);

    useEffect(function () {
      if (view !== 'calendar') return undefined;
      const el = scrollRef.current;
      if (!el) return undefined;
      let restoreTimer = null;
      if (!didRestoreRef.current) {
        didRestoreRef.current = true;
        // Coming back from another view: restore where the user was; first mount: today.
        if (calendarScrollRef.current > 0) {
          // Restoring must not look like a scroll: no month label, no scroll state.
          restoringRef.current = true;
          el.scrollTop = calendarScrollRef.current;
          setScrolling(false);
          setMonthPhase(0);
          restoreTimer = setTimeout(function () { restoringRef.current = false; }, 120);
        } else {
          scrollToSection(todayIndex, false);
        }
      }
      function onScroll() {
        if (restoringRef.current) return;
        const userScroll = !programmaticRef.current;
        if (userScroll) snapAnimRef.current += 1; // a real scroll cancels a wheel animation
        calendarScrollRef.current = el.scrollTop;
        setScrolling(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(function () {
          setScrolling(false);
          writeUi({ scroll: el.scrollTop });
        }, 180);
        // Header month = the month occupying the most visible area, like Dida.
        const viewTop = el.scrollTop + WEEK_H;
        const viewBottom = el.scrollTop + el.clientHeight;
        let best = currentSection;
        let bestHeight = -1;
        for (let i = 0; i < sections.length; i += 1) {
          const node = sectionNode(sections[i]);
          if (!node) continue;
          const top = node.offsetTop;
          const bottom = top + node.offsetHeight;
          const visible = Math.min(bottom, viewBottom) - Math.max(top, viewTop);
          if (visible > bestHeight) {
            bestHeight = visible;
            best = i;
          }
        }
        setCurrentSection(best);
        // Endless canvas: extend when nearing either edge. This must also run for
        // programmatic (wheel-animation) scrolling, otherwise the wheel never
        // triggers the next month batch.
        if (el.scrollTop < 240) extendMonths('up');
        else if (el.scrollTop > el.scrollHeight - el.clientHeight - 240) extendMonths('down');
      }
      el.addEventListener('scroll', onScroll, { passive: true });

      // Dida style: intercept the mouse wheel and animate one row per notch, then
      // stop exactly there (no extra snap). Touchpads keep native scrolling.
      function onWheel(event) {
        const touchpad = event.deltaMode === 0 && Math.abs(event.deltaY) < 50;
        // At an edge the scroll offset cannot change, so no scroll event would
        // fire to trigger month extension — ask for it from the wheel itself.
        const maxNow = el.scrollHeight - el.clientHeight;
        if (event.deltaY < 0 && el.scrollTop <= ROW_H) {
          if (extendMonths('up')) { event.preventDefault(); return; }
        } else if (event.deltaY > 0 && el.scrollTop >= maxNow - ROW_H) {
          if (extendMonths('down')) { event.preventDefault(); return; }
        }
        if (touchpad) {
          // Touchpad: keep native scrolling, but once the gesture goes quiet
          // (fingers lifted, no wheel events) glide to the nearest whole row.
          if (touchpadSnapRef.current) clearTimeout(touchpadSnapRef.current);
          touchpadSnapRef.current = setTimeout(function () {
            touchpadSnapRef.current = null;
            const node = scrollRef.current;
            if (!node) return;
            const offset = node.scrollTop % ROW_H;
            if (offset > 0) animateScrollTo(node, node.scrollTop - offset, 240);
          }, 360);
          return;
        }
        event.preventDefault();
        const max = el.scrollHeight - el.clientHeight;
        const current = el.scrollTop;
        const dir = event.deltaY > 0 ? 1 : -1;
        const pending = wheelTargetRef.current;
        // Direction reversal: if the pending target lies behind us, restart from the
        // real position — otherwise the page jumps backward before moving forward.
        const from = pending === null || (pending - current) * dir < 0 ? current : pending;
        const next = Math.max(0, Math.min(max, from + dir * ROW_H));
        wheelTargetRef.current = next;
        animateScrollTo(el, next, 200);
      }
      el.addEventListener('wheel', onWheel, { passive: false });
      return function () {
        el.removeEventListener('scroll', onScroll);
        el.removeEventListener('wheel', onWheel);
        if (timerRef.current) clearTimeout(timerRef.current);
        if (touchpadSnapRef.current) clearTimeout(touchpadSnapRef.current);
        if (restoreTimer) clearTimeout(restoreTimer);
        restoringRef.current = false;
      };
    }, [sections, view]);

    useEffect(function () {
      if (!contextMenu) return undefined;
      function onDown(event) {
        if (event.button !== 0) return;
        const target = event.target;
        if (target && target.closest && target.closest('[data-ctxmenu]')) return;
        setContextMenu(null);
        setTagTarget(null);
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () {
        window.removeEventListener('pointerdown', onDown, true);
      };
    }, [contextMenu]);

    useEffect(function () {
      if (!festivalPanel) return undefined;
      function onDown(event) {
        if (event.button !== 0) return;
        const target = event.target;
        if (target && target.closest && target.closest('[data-festivalpanel]')) return;
        // Dismissing by an outside click must not fall through to "new task on empty cell".
        suppressClickRef.current = Date.now();
        setFestivalPanel(null);
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () {
        window.removeEventListener('pointerdown', onDown, true);
      };
    }, [festivalPanel]);

    useEffect(function () {
      if (!dayPanel) return undefined;
      function onDown(event) {
        if (event.button !== 0) return;
        const target = event.target;
        // Keep the day panel open while interacting with the detail popup it spawned.
        if (target && target.closest && (target.closest('[data-daypanel]') || target.closest('[data-detail]'))) return;
        suppressClickRef.current = Date.now();
        setDayPanel(null);
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () {
        window.removeEventListener('pointerdown', onDown, true);
      };
    }, [dayPanel]);

    // Pressing anywhere outside the detail panel closes it (and does not open a new card).
    useEffect(function () {
      if (!detailId) return undefined;
      function onDown(event) {
        if (event.button !== 0) return;
        const target = event.target;
        if (!target || !target.closest) return;
        if (target.closest('[data-detail]')) return;
        if (target.closest('[data-task]')) return;
        if (target.closest('[data-ctxmenu]')) return;
        lastClosedRef.current = Date.now();
        closeDetail();
        setTagTarget(null);
      }
      window.addEventListener('pointerdown', onDown, true);
      return function () {
        window.removeEventListener('pointerdown', onDown, true);
      };
    }, [detailId]);

    const activeItems = useMemo(function () {
      return items.filter(function (item) { return !item.deleted; });
    }, [items]);

    const trashItems = useMemo(function () {
      return items.filter(function (item) { return item.deleted; });
    }, [items]);

    const holidayMap = useMemo(function () {
      const map = {};
      for (const entry of holidays) map[entry.date] = entry;
      return map;
    }, [holidays]);

    // Folk festivals (元宵/七夕/重阳/腊八) computed from the lunar table for the
    // years currently on screen; they only get a blue bar, never a 休/班 badge.
    const folkFestivals = useMemo(function () {
      const map = {};
      const from = new Date(monthRange.from.getFullYear(), 0, 1);
      const to = new Date(monthRange.to.getFullYear(), 11, 31);
      for (let cursor = new Date(from); cursor <= to; cursor = addDays(cursor, 1)) {
        const info = lunarMonthDay(cursor);
        const name = FOLK_FESTIVALS[info.month + '-' + info.day];
        if (!name || info.leap) continue;
        map[dateKey(cursor)] = { date: dateKey(cursor), state: -1, name: name };
      }
      return map;
    }, [monthRange]);

    const allHolidays = useMemo(function () {
      return Object.assign({}, folkFestivals, holidayMap);
    }, [folkFestivals, holidayMap]);

    // Only the first day of each holiday name in a year gets the blue bar
    // (Dida behaviour): 元旦 shows on Jan 1, not on the following rest days.
    const holidayLeads = useMemo(function () {
      const earliest = {};
      for (const key of Object.keys(allHolidays)) {
        const entry = allHolidays[key];
        if (entry.state !== 1) continue;
        const group = entry.date.slice(0, 4) + '|' + entry.name;
        if (!earliest[group] || entry.date < earliest[group]) earliest[group] = entry.date;
      }
      const leads = {};
      for (const key of Object.keys(earliest)) leads[earliest[key]] = true;
      return leads;
    }, [allHolidays]);

    const byDate = useMemo(function () {
      const map = {};
      for (const item of activeItems) {
        if (!uiSettings.showCompletedInCal && item.done) continue;
        if (!map[item.date]) map[item.date] = [];
        map[item.date].push(item);
      }
      for (const key of Object.keys(map)) {
        map[key].sort(function (a, b) {
          // Dida rule: unfinished on top, finished below (checking a task moves it down).
          if (a.done !== b.done) return a.done ? 1 : -1;
          const ao = typeof a.sortOrder === 'number' ? a.sortOrder : 0;
          const bo = typeof b.sortOrder === 'number' ? b.sortOrder : 0;
          if (ao !== bo) return ao - bo;
          return String(a.time || '99:99').localeCompare(String(b.time || '99:99'));
        });
      }
      return map;
    }, [activeItems, uiSettings.showCompletedInCal]);

    const detail = detailId ? items.find(function (item) { return item.id === detailId; }) : null;

    function scrollToSection(index, smooth) {
      const el = scrollRef.current;
      const node = sectionNode(sections[index]);
      if (!el || !node) return;
      // Leave room for the sticky weekday bar, otherwise the section's first row
      // is cut in half under it.
      const elRect = el.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      const top = el.scrollTop + (nodeRect.top - elRect.top) - WEEK_H;
      el.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
      setCurrentSection(index);
    }

    function jumpToMonth(year, month) {
      const idx = sections.findIndex(function (s) { return s.year === year && s.month === month; });
      if (idx >= 0) {
        // Like Dida's GotoCalDate: jump straight there, no long smooth scroll.
        scrollToSection(idx, false);
        return;
      }
      // Target month sits outside the loaded range: widen the range, then scroll
      // once the new sections exist.
      pendingJumpRef.current = { year: year, month: month };
      const target = new Date(year, month, 1);
      setMonthRange(function (prev) {
        return {
          from: target < prev.from ? target : prev.from,
          to: target > prev.to ? target : prev.to,
        };
      });
    }

    function goToday() {
      scrollToSection(todayIndex, true);
    }

    // Close the year/month picker on any outside pointerdown.
    useEffect(function () {
      if (!yearPicker) return undefined;
      function onDown(event) {
        const target = event.target;
        if (target && target.closest && (target.closest('[data-yearpicker]') || target.closest('[data-monthtoggle]'))) return;
        setYearPicker(null);
      }
      document.addEventListener('pointerdown', onDown, true);
      return function () {
        document.removeEventListener('pointerdown', onDown, true);
      };
    }, [yearPicker]);

    // A jump requested for a month outside the loaded range runs after the new
    // sections have been rendered.
    useEffect(function () {
      const pending = pendingJumpRef.current;
      if (!pending) return;
      const idx = sections.findIndex(function (s) { return s.year === pending.year && s.month === pending.month; });
      if (idx < 0) return;
      pendingJumpRef.current = null;
      scrollToSection(idx, false);
    }, [sections]);

    async function reorderDay(date, ids) {
      try {
        await apiPost('/mutate', { op: 'reorder', date: date, ids: ids });
        const map = new Map();
        ids.forEach(function (id, index) { map.set(id, index); });
        setItems(function (prev) {
          return prev.map(function (item) {
            if (item.date === date && map.has(item.id)) {
              return Object.assign({}, item, { sortOrder: map.get(item.id) });
            }
            return item;
          });
        });
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    function updateSettings(patch) {
      const next = writeSettings(patch);
      setUiSettings(next);
      // The host also needs the week-start preference: calendar_summary computes
      // "this week" from settings.weekStart, so mirror it into SQLite on change.
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'weekStart')) {
        fetch('/calendar-lite/mutate', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'setSettings', settings: { weekStart: next.weekStart === 0 ? 'sun' : 'mon' } }),
        }).catch(function () { /* host may still be starting up */ });
      }
    }

    function downloadText(name, text, mime) {
      try {
        const blob = new Blob([text], { type: mime + ';charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function loadAllForExport() {
      const data = await apiGet('/state');
      return {
        items: data.items || [],
        tags: Array.isArray(data.tags) && data.tags.length ? data.tags : tags,
        settings: data.settings || dataSettings,
      };
    }

    async function exportJson() {
      try {
        const all = await loadAllForExport();
        downloadText(
          'calendar-lite-' + dateKey(today) + '.json',
          JSON.stringify({ version: 1, tags: all.tags, settings: all.settings, items: all.items }, null, 2),
          'application/json'
        );
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    function csvCell(value) {
      return '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
    }

    async function exportCsv() {
      try {
        const all = await loadAllForExport();
        const header = ['id', 'title', 'date', 'time', 'done', 'doneAt', 'tags', 'note', 'deleted'];
        const lines = all.items.map(function (item) {
          return [
            item.id,
            item.title,
            item.date,
            item.time || '',
            item.done ? '1' : '0',
            item.doneAt || '',
            (item.tags || []).join(';'),
            (item.note || '').replace(/\r?\n/g, ' '),
            item.deleted ? '1' : '0',
          ].map(csvCell).join(',');
        });
        downloadText(
          'calendar-lite-' + dateKey(today) + '.csv',
          '\ufeff' + [header.map(csvCell).join(',')].concat(lines).join('\n'),
          'text/csv'
        );
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function openDataDir() {
      try {
        await apiPost('/open-data-dir', {});
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function refreshHolidayData() {
      try {
        const data = await apiPost('/refresh-holidays', {});
        const parts = Object.keys(data.updated || {}).map(function (year) {
          return year + ' 年 ' + data.updated[year] + ' 天';
        });
        showMessage('节假日已更新：' + (parts.join('，') || '无变化'));
        await reload();
      } catch (e) {
        showMessage('节假日更新失败：' + String((e && e.message) || e));
      }
    }

    async function setTrashRetention(days) {
      try {
        const data = await apiPost('/mutate', { op: 'setSettings', settings: { trashRetentionDays: days } });
        if (data.settings) setDataSettings(data.settings);
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    function patchItem(next) {
      setItems(function (prev) {
        const index = prev.findIndex(function (it) { return it.id === next.id; });
        if (index < 0) return prev.concat([next]);
        const copy = prev.slice();
        copy[index] = next;
        return copy;
      });
    }

    async function saveAdd(payload) {
      try {
        const data = await apiPost('/mutate', Object.assign({ op: 'add' }, payload));
        if (data.item) patchItem(data.item);
        if (Array.isArray(data.tags)) setTags(data.tags);
        lastClosedRef.current = Date.now();
        setAddDraft(null);
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function toggleItem(item) {
      try {
        const data = await apiPost('/mutate', { op: 'toggle', id: item.id, done: !item.done });
        if (data.item) patchItem(data.item);
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function updateItem(payload) {
      try {
        const data = await apiPost('/mutate', Object.assign({ op: 'update' }, payload));
        if (data.item) patchItem(data.item);
        if (Array.isArray(data.tags)) setTags(data.tags);
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function removeItem(item) {
      try {
        const data = await apiPost('/mutate', { op: 'remove', id: item.id });
        if (data.item) patchItem(data.item);
        closeDetail();
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function restoreItem(item) {
      try {
        const data = await apiPost('/mutate', { op: 'restore', id: item.id });
        if (data.item) patchItem(data.item);
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function purgeItem(item) {
      try {
        await apiPost('/mutate', { op: 'purge', id: item.id });
        setItems(function (prev) { return prev.filter(function (it) { return it.id !== item.id; }); });
        closeDetail();
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function purgeAllTrash() {
      try {
        await apiPost('/mutate', { op: 'purgeAll' });
        setItems(function (prev) { return prev.filter(function (it) { return !it.deleted; }); });
        closeDetail();
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    async function tagAction(op, payload) {
      try {
        const data = await apiPost('/mutate', Object.assign({ op: op }, payload));
        if (Array.isArray(data.tags)) setTags(data.tags);
        if (op === 'renameTag' || op === 'deleteTag') await reload();
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    function onTaskMenu(item, x, y) {
      setContextMenu({
        item: item,
        x: Math.max(8, Math.min(x, window.innerWidth - 170)),
        y: Math.max(8, Math.min(y, window.innerHeight - 160)),
      });
      setAddDraft(null);
      closeDetail();
    }

    // Close the detail panel without dropping in-progress edits: blur first so the
    // panel's commit() runs while the input is still in the DOM, then unmount.
    function closeDetail() {
      const active = document.activeElement;
      if (
        active
        && typeof active.blur === 'function'
        && typeof active.closest === 'function'
        && active.closest('[data-detail]')
      ) {
        active.blur();
      }
      setDetailId(null);
      setDetailPos(null);
    }

    function openDetailPlain(item) {
      if (Date.now() - suppressClickRef.current < 300) return;
      setAddDraft(null);
      setDetailPos(null);
      setDetailId(item.id);
    }

    async function addTaskFromList(payload) {
      try {
        const data = await apiPost('/mutate', Object.assign({ op: 'add' }, payload));
        if (data.item) patchItem(data.item);
        if (Array.isArray(data.tags)) setTags(data.tags);
      } catch (e) {
        showMessage(String((e && e.message) || e));
      }
    }

    function onTaskPointerDown(item, event, fromPanel) {
      if (event.button !== 0) return;
      const rect = event.currentTarget.getBoundingClientRect();
      dragStateRef.current = {
        item: item,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        width: rect.width,
        rectTop: rect.top,
        active: false,
        overDate: null,
        fromPanel: fromPanel === true,
      };
    }

    useEffect(function () {
      function onMove(event) {
        const state = dragStateRef.current;
        if (!state) return;
        if (!state.active) {
          if (Math.abs(event.clientX - state.startX) + Math.abs(event.clientY - state.startY) < 8) return;
          state.active = true;
          document.body.style.userSelect = 'none';
          document.body.style.cursor = 'grabbing';
          setDayPanel(null);
        }
        let overDate = null;
        const el = document.elementFromPoint(event.clientX, event.clientY);
        if (el && el.closest) {
          const cell = el.closest('[data-cell]');
          if (cell) overDate = cell.getAttribute('data-date');
        }
        state.overDate = overDate;
        setDrag({
          item: state.item,
          x: event.clientX,
          y: event.clientY,
          offsetX: state.offsetX,
          offsetY: state.offsetY,
          width: state.width,
          overDate: overDate,
        });
      }
      function onUp() {
        const state = dragStateRef.current;
        dragStateRef.current = null;
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        if (state) {
          if (state.active) {
            // A real drag: swallow the click that follows the pointerup.
            suppressClickRef.current = Date.now();
            if (state.overDate && state.overDate !== state.item.date) {
              updateItem({ id: state.item.id, date: state.overDate });
            }
          } else if (state.fromPanel) {
            // A tap inside the day panel: it opens the detail itself, swallow the click.
            suppressClickRef.current = Date.now();
            // Dida rule: Mon~Thu put the detail to the right of the day panel,
            // Fri~Sun to its left (anchored by `right` so the gap is exact).
            const panel = dayPanelRef.current;
            const panelWidth = panel ? (panel.width || 280) : 280;
            const baseX = panel ? panel.x : 8;
            const weekday = panel ? parseKey(panel.date).getDay() : 1; // 0 = Sunday
            const toLeft = weekday === 5 || weekday === 6 || weekday === 0;
            const y = Math.max(8, Math.min(state.rectTop || 80, window.innerHeight - 420));
            if (toLeft) {
              const gap = 8;
              setDetailPos({ right: Math.max(8, window.innerWidth - baseX + gap), y: y });
            } else {
              const x = Math.max(8, Math.min(baseX + panelWidth + 8, window.innerWidth - 344 - 8));
              setDetailPos({ x: x, y: y });
            }
            setDetailId(state.item.id);
          }
        }
        setDrag(null);
      }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      return function () {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
    }, []);

    function extendMonths(dir) {
      const now = Date.now();
      if (now - extendGuardRef.current < 400) return false;
      extendGuardRef.current = now;
      // Prepend/append changes the scroll offset: cancel any running wheel
      // animation so it cannot drag the position back to the old target.
      snapAnimRef.current += 1;
      wheelTargetRef.current = null;
      programmaticRef.current = false;
      const el = scrollRef.current;
      const sec = sections[currentSection];
      const node = sectionNode(sections[currentSection]);
      if (el && sec && node) {
        // Remember the anchor section's viewport offset, not offsetTop: offsetTop
        // depends on offsetParent and breaks when the container is not positioned.
        anchorRef.current = {
          year: sec.year,
          month: sec.month,
          viewTop: node.getBoundingClientRect().top - el.getBoundingClientRect().top,
        };
      }
      setMonthRange(function (prev) {
        if (dir === 'up') return { from: new Date(prev.from.getFullYear(), prev.from.getMonth() - 2, 1), to: prev.to };
        return { from: prev.from, to: new Date(prev.to.getFullYear(), prev.to.getMonth() + 2, 1) };
      });
      return true;
    }

    // After months are prepended, keep the anchor section at the same viewport offset.
    // useLayoutEffect runs before paint, so the user never sees the shifted frame.
    useLayoutEffect(function () {
      const anchor = anchorRef.current;
      if (!anchor) return;
      anchorRef.current = null;
      const idx = sections.findIndex(function (s) { return s.year === anchor.year && s.month === anchor.month; });
      const node = sectionNode(sections[idx]);
      const el = scrollRef.current;
      if (idx >= 0 && node && el) {
        const currentTop = node.getBoundingClientRect().top - el.getBoundingClientRect().top;
        el.scrollTop = el.scrollTop + currentTop - anchor.viewTop;
        setCurrentSection(idx);
      }
    }, [sections]);

    function openDetail(item, column, event) {
      if (Date.now() - suppressClickRef.current < 300) return;
      setAddDraft(null);
      setContextMenu(null);
      const cellEl = event && event.currentTarget ? event.currentTarget.closest('[data-cell]') : null;
      const cellRect = cellEl ? cellEl.getBoundingClientRect() : null;
      if (!cellRect) {
        setDetailPos(null);
        setDetailId(item.id);
        return;
      }
      const CARD_W = 368;
      let left;
      if (column <= 3) {
        left = cellRect.right;
      } else {
        left = cellRect.left - CARD_W;
      }
      const container = scrollRef.current ? scrollRef.current.getBoundingClientRect() : null;
      const minLeft = (container ? container.left : 0) + 8;
      const maxLeft = (container ? container.right : window.innerWidth) - CARD_W - 8;
      left = Math.max(minLeft, Math.min(left, maxLeft));
      let top = cellRect.top + 6;
      if (top + 320 > window.innerHeight - 16) top = Math.max(16, window.innerHeight - 320 - 16);
      setDetailPos({ x: left, y: top });
      setDetailId(item.id);
    }

    const snapAnimRef = useRef(0);
    const wheelTargetRef = useRef(null);
    const touchpadSnapRef = useRef(null);

    // Month label lingers and fades slowly (like Dida); the date/lunar under it
    // stays hidden until the fade finishes.
    useEffect(function () {
      if (scrolling) {
        setMonthPhase(1);
        return undefined;
      }
      const fadeTimer = setTimeout(function () { setMonthPhase(2); }, 650);
      const hideTimer = setTimeout(function () { setMonthPhase(0); }, 1400);
      return function () {
        clearTimeout(fadeTimer);
        clearTimeout(hideTimer);
      };
    }, [scrolling]);

    /** Ease the scroll container to `target` over `duration` ms (cancellable). */
    function animateScrollTo(el, target, duration) {
      const start = el.scrollTop;
      const delta = target - start;
      if (!delta) return;
      const token = ++snapAnimRef.current;
      const t0 = performance.now();
      programmaticRef.current = true;
      function step(now) {
        if (snapAnimRef.current !== token) return;
        const progress = Math.min(1, (now - t0) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        el.scrollTop = start + delta * eased;
        if (progress < 1) {
          requestAnimationFrame(step);
        } else {
          setTimeout(function () {
            if (snapAnimRef.current === token) {
              programmaticRef.current = false;
              wheelTargetRef.current = null;
            }
          }, 40);
        }
      }
      requestAnimationFrame(step);
    }

    function onCellClick(event, day, column) {
      if (event.target && event.target.closest && event.target.closest('[data-task]')) return;
      if (Date.now() - suppressClickRef.current < 300) return;
      if (Date.now() - lastClosedRef.current < 250) return;
      // Clicking a bare day while some popover is open should only dismiss it.
      if (festivalPanel) {
        setFestivalPanel(null);
        return;
      }
      if (dayPanel) {
        setDayPanel(null);
        return;
      }
      // Any click on a day while a card is open just closes it (Dida behaviour).
      if (addDraft) {
        setAddDraft(null);
        return;
      }
      const key = dateKey(day);
      const cellRect = event.currentTarget.getBoundingClientRect();
      const CARD_W = 368;
      let left;
      if (column <= 3) {
        // Mon~Thu: the card's LEFT edge sits on the NEXT day's left edge (= this cell's right edge)
        left = cellRect.right;
      } else {
        // Fri~Sun: the card's RIGHT edge sits on the PREVIOUS day's right edge (= this cell's left edge)
        left = cellRect.left - CARD_W;
      }
      const container = scrollRef.current ? scrollRef.current.getBoundingClientRect() : null;
      const minLeft = (container ? container.left : 0) + 8;
      const maxLeft = (container ? container.right : window.innerWidth) - CARD_W - 8;
      left = Math.max(minLeft, Math.min(left, maxLeft));
      let top = cellRect.top + 6;
      if (top + 320 > window.innerHeight - 16) top = Math.max(16, window.innerHeight - 320 - 16);
      setAddDraft({ date: key, x: left, y: top });
      closeDetail();
    }

    function renderCell(day, column, cellSection, isSectionHead) {
      const key = dateKey(day);
      const list = byDate[key] || [];
      // Dim every day that does not belong to the month currently shown in the header.
      const displayMonth = sections[currentSection] ? sections[currentSection].month : cellSection.month;
      const outside = day.getMonth() !== displayMonth;
      const isToday = key === dateKey(today);
      const isFirst = day.getDate() === 1;
      const weekend = day.getDay() === 0 || day.getDay() === 6;
      const hideDate = outside && uiSettings.hideOtherMonths;
      // While scrolling (and while the month label fades out), the floating month
      // sits over the section's first row — hide the day/lunar cells it covers.
      // The label is wider than one cell on narrow windows, so measure how many
      // columns it spans instead of always hiding just the first one.
      let monthCover = 1;
      const scrollEl = scrollRef.current;
      if (scrollEl && scrollEl.clientWidth > 0) {
        const cellWidth = scrollEl.clientWidth / 7;
        const label = cellSection.year + '年' + (cellSection.month + 1) + '月';
        let labelWidth = 16; // padding
        for (const ch of label) labelWidth += /[0-9]/.test(ch) ? 13 : 24;
        monthCover = Math.max(1, Math.min(7, Math.ceil(labelWidth / cellWidth)));
      }
      const hideUnderMonth = monthPhase !== 0 && isSectionHead === true && column < monthCover;
      const holiday = allHolidays[key] || null;
      const badge = uiSettings.showHolidayBadge && holiday && holiday.state >= 0 ? holiday.state : null;
      // Dida rule: 调休补班日只出红「班」标；同名的连续假期只有第一天出蓝条。
      const festival = uiSettings.showFestivalBar && holiday && holiday.name && holiday.state !== 0 && (holiday.state === -1 || holidayLeads[key]) ? holiday : null;
      const maxBars = festival ? 2 : 3;
      const visible = list.slice(0, maxBars);
      const extra = list.length - visible.length;
      const dropTarget = drag && drag.overDate === key;
      return h('div', {
        key: key + '-' + column,
        'data-cell': '1',
        'data-date': key,
        style: Object.assign({}, S.cell, weekend && !outside ? S.cellWeekend : null, isToday ? S.cellToday : null, addDraft && addDraft.date === key ? S.cellActive : null, dropTarget ? S.cellDrop : null),
        onClick: function (event) { onCellClick(event, day, column); },
      },
        h('div', { style: S.cellHead },
          (hideDate || hideUnderMonth)
            ? null
            : h('span', { style: S.dayNumWrap },
                isToday
                  ? h(TodayBadge, { day: day.getDate() })
                  : h('span', { style: Object.assign({}, S.dayNum, outside ? S.dayNumOutside : null) }, isFirst ? (day.getMonth() + 1) + '月1日' : day.getDate()),
                badge !== null ? h('span', { style: Object.assign({}, badge === 1 ? S.badgeOff : S.badgeWork, outside ? { opacity: 0.4 } : null) }, badge === 1 ? '休' : '班') : null
              ),
          (uiSettings.lunar && !hideDate && !hideUnderMonth) ? h('span', { style: S.lunar }, lunarText(day)) : null
        ),
        h('div', { style: S.cellBody },
          festival ? h('div', {
            style: S.festBar,
            title: festival.name,
            onClick: function (event) {
              event.stopPropagation();
              const cellEl = event.currentTarget.closest('[data-cell]');
              const cellRect = cellEl ? cellEl.getBoundingClientRect() : event.currentTarget.getBoundingClientRect();
              const panelWidth = 280;
              const weekday = day.getDay(); // 0 = Sunday
              const toLeft = weekday === 5 || weekday === 6 || weekday === 0;
              const x = toLeft ? cellRect.left - panelWidth - 8 : cellRect.right + 8;
              setFestivalPanel({
                date: key,
                name: festival.name,
                state: festival.state,
                x: Math.max(8, Math.min(x, window.innerWidth - panelWidth - 8)),
                y: Math.max(8, Math.min(cellRect.top, window.innerHeight - 240)),
              });
            },
          }, festival.name) : null,
          visible.map(function (item, index) {
            const isLast = index === visible.length - 1;
            if (isLast && extra > 0) {
              return h('div', { key: item.id, style: S.lastRow },
                h(TaskBar, {
                  item: item,
                  onOpen: function (target, event) { openDetail(target, column, event); },
                  onMenu: onTaskMenu,
                  onPointerDown: onTaskPointerDown,
                  dragging: !!(drag && drag.item.id === item.id),
                  style: { flex: 1, minWidth: 0 },
                }),
                h('div', {
                  style: S.moreBox,
                  onClick: function (event) {
                    event.stopPropagation();
                    const cellEl = event.currentTarget.closest('[data-cell]');
                    const cellRect = cellEl ? cellEl.getBoundingClientRect() : null;
                    const cellWidth = cellRect ? cellRect.width : 200;
                    const width = Math.round(cellWidth * 1.5);
                    const rect = event.currentTarget.getBoundingClientRect();
                    setDayPanel({
                      date: key,
                      width: width,
                      x: Math.max(8, Math.min(cellRect ? cellRect.left : rect.left, window.innerWidth - width - 8)),
                      y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 400)),
                    });
                  },
                }, '+' + extra)
              );
            }
            return h(TaskBar, {
              key: item.id,
              item: item,
              onOpen: function (target, event) { openDetail(target, column, event); },
              onMenu: onTaskMenu,
              onPointerDown: onTaskPointerDown,
              dragging: !!(drag && drag.item.id === item.id),
            });
          })
        )
      );
    }

    function openSearch() {
      setSearchOpen(true);
    }

    function expandSearch(query) {
      setSearchQuery(query);
      setView('search');
      setSearchOpen(false);
    }

    function navItem(kind, label, Icon) {
      const on = view === kind;
      return h('button', {
        key: kind,
        title: label,
        style: Object.assign({}, S.navBtn, on ? S.navBtnOn : null),
        onClick: function () {
          if (kind === 'search') {
            openSearch();
            return;
          }
          setView(kind);
        },
      }, h(Icon, { size: 18 }));
    }

    const activeSection = sections[currentSection] || sections[0];

    const calendarView = h('div', { style: S.calendar },
      h('div', { style: S.header },
        h('div', { style: S.headerLeft },
          h('button', {
            'data-monthtoggle': true,
            style: Object.assign({}, S.monthTitle, {
              background: monthHover ? '#F1F3F6' : 'transparent',
              border: 'none',
              padding: '4px 8px',
              cursor: 'pointer',
              borderRadius: 6,
              textAlign: 'left',
              fontFamily: 'inherit',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              transition: 'background .15s ease',
            }),
            onMouseEnter: function () { setMonthHover(true); },
            onMouseLeave: function () { setMonthHover(false); },
            onClick: function (event) {
              const rect = event.currentTarget.getBoundingClientRect();
              setYearPicker({ year: activeSection.year, x: rect.left, y: rect.bottom + 6 });
            },
          },
            activeSection.year + '年' + (activeSection.month + 1) + '月',
            h('span', { style: Object.assign({}, S.monthCaret, monthHover ? S.monthCaretOn : null) }, '▾')
          )
        ),
        h('div', { style: S.headerLeft },
          h('button', { style: S.todayBtn, onClick: goToday }, '今天')
        )
      ),
      yearPicker
        ? h('div', {
            'data-yearpicker': true,
            style: Object.assign({}, S.yearPicker, {
              left: Math.max(8, Math.min(yearPicker.x, window.innerWidth - 300)),
              top: yearPicker.y,
            }),
          },
            h('div', { style: S.yearPickerHead },
              h('div', { style: S.yearPickerTitle }, yearPicker.year + '年'),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 2 } },
                h('button', { style: S.iconBtn, onClick: function () { setYearPicker(function (p) { return p ? { year: p.year - 1, x: p.x, y: p.y } : p; }); } }, '‹'),
                h('button', {
                  style: S.iconBtn,
                  title: '回到当前月',
                  onClick: function () {
                    setYearPicker(null);
                    scrollToSection(todayIndex, true);
                  },
                }, '○'),
                h('button', { style: S.iconBtn, onClick: function () { setYearPicker(function (p) { return p ? { year: p.year + 1, x: p.x, y: p.y } : p; }); } }, '›')
              )
            ),
            h('div', { style: S.yearPickerGrid },
              [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(function (m) {
                const on = yearPicker.year === activeSection.year && m === activeSection.month;
                return h('div', {
                  key: m,
                  style: S.yearPickerCell,
                  onClick: function () {
                    const year = yearPicker.year;
                    setYearPicker(null);
                    jumpToMonth(year, m);
                  },
                }, on
                  ? h('svg', { width: 40, height: 40, viewBox: '0 0 40 40', style: { display: 'block' } },
                      h('circle', { cx: 20, cy: 20, r: 20, fill: '#4A4F57' }),
                      h('text', {
                        x: 20,
                        y: 25,
                        textAnchor: 'middle',
                        fill: '#fff',
                        fontSize: 11.5,
                        fontWeight: 600,
                      }, (m + 1) + '月')
                    )
                  : (m + 1) + '月');
              })
            )
          )
        : null,
      h('div', { ref: scrollRef, style: S.scroll },
        h('div', { style: S.weekBar }, weekBarLabels(uiSettings.weekStart).map(function (name) {
          return h('div', { key: name, style: S.weekCell }, name);
        })),
        sections.map(function (sec, index) {
          return h('div', {
            key: sec.year + '-' + sec.month,
            'data-month': index,
            ref: function (node) {
              const key = sec.year + '-' + sec.month;
              if (node) sectionRefs.current[key] = node;
              else delete sectionRefs.current[key];
            },
            style: S.section,
          },
            h('div', { style: Object.assign({}, S.monthFloat, { opacity: monthPhase === 1 ? 1 : 0 }) }, sec.year + '年' + (sec.month + 1) + '月'),
            sec.weeks.map(function (week, weekIndex) {
              return h('div', { key: weekIndex, style: S.row }, week.map(function (day, column) {
                return renderCell(day, column, sec, weekIndex === 0);
              }));
            })
          );
        })
      )
    );

    return h('div', { style: S.root },
      h('div', { style: S.nav },
        navItem('calendar', '日历', CalIcon),
        navItem('tasks', '任务', CheckIcon),
        navItem('search', '搜索', SearchIcon),
        navItem('settings', '设置', GearIcon)
      ),
      h('div', { style: S.main },
        view === 'calendar'
          ? calendarView
          : view === 'tasks'
            ? h(TaskView, {
                items: activeItems,
                trash: trashItems,
                tags: tags,
                today: today,
                summaryRange: uiSettings.summaryRange,
                detail: detail,
                onToggle: toggleItem,
                onAdd: addTaskFromList,
                onOpen: openDetailPlain,
                onRestore: restoreItem,
                onPurge: purgeItem,
                onPurgeAll: purgeAllTrash,
                onTagAction: tagAction,
                onUpdate: updateItem,
                onRemove: removeItem,
                onCloseDetail: function () { closeDetail(); },
              })
            : view === 'search'
              ? h(SearchView, {
                  query: searchQuery,
                  items: activeItems,
                  detail: detail,
                  tags: tags,
                  onToggle: toggleItem,
                  onUpdate: updateItem,
                  onRemove: removeItem,
                  onClose: function () { closeDetail(); },
                  onOpen: openDetailPlain,
                })
              : view === 'settings'
                ? h(SettingsView, {
                    settings: uiSettings,
                    dataSettings: dataSettings,
                    dataPath: dataPath,
                    onChange: updateSettings,
                    onTrashRetention: setTrashRetention,
                    onOpenDir: openDataDir,
                    onRefreshHolidays: refreshHolidayData,
                    onExportJson: exportJson,
                    onExportCsv: exportCsv,
                    onImported: reload,
                  })
                : h(Placeholder, { kind: view }),
        searchOpen ? h(SearchOverlay, {
          items: activeItems,
          onClose: function () { setSearchOpen(false); },
          onOpen: function (item, query) {
            setSearchOpen(false);
            setSearchQuery(query || '');
            setView('search');
            setDetailId(item.id);
            setDetailPos(null);
          },
          onExpand: expandSearch,
          onQuery: function (query) { setSearchQuery(query); },
        }) : null,
        drag ? h('div', {
          style: Object.assign({}, S.dragGhost, {
            left: drag.x - drag.offsetX,
            top: drag.y - drag.offsetY,
            width: drag.width,
          }),
        }, drag.item.title) : null,
        addDraft ? h(AddCard, {
          draft: addDraft,
          tags: tags,
          onSave: saveAdd,
          onClose: function () { lastClosedRef.current = Date.now(); setAddDraft(null); },
        }) : null,
        detail && view !== 'search' ? h(DetailPanel, {
          key: detail.id,
          item: detail,
          tags: tags,
          pos: detailPos,
          onToggle: toggleItem,
          onUpdate: updateItem,
          onRemove: removeItem,
          onClose: function () { closeDetail(); },
        }) : null,
        dayPanel ? h(DayPanel, {
          date: dayPanel.date,
          x: dayPanel.x,
          y: dayPanel.y,
          width: dayPanel.width,
          items: byDate[dayPanel.date] || [],
          onOpen: function (item) { setDayPanel(null); openDetailPlain(item); },
          onDragStart: function (item, event) {
            onTaskPointerDown(item, event, true);
          },
        }) : null,
        festivalPanel ? h(FestivalPanel, festivalPanel) : null,
        contextMenu ? h('div', {
          'data-ctxmenu': '1',
          style: Object.assign({}, S.ctxMenu, { left: contextMenu.x, top: contextMenu.y }),
        },
          h('div', {
            style: S.ctxItem,
            onMouseEnter: function () {
              setTagTarget({ item: contextMenu.item, x: contextMenu.x + 165, y: contextMenu.y - 4 });
            },
            onClick: function () {
              setTagTarget({ item: contextMenu.item, x: contextMenu.x + 165, y: contextMenu.y - 4 });
            },
          }, h(TagIcon, { size: 15, color: '#6B7280' }), h('span', null, '标签')),
          h('div', {
            style: Object.assign({}, S.ctxItem, S.ctxDanger),
            onMouseEnter: function () { setTagTarget(null); },
            onClick: function () { removeItem(contextMenu.item); setContextMenu(null); setTagTarget(null); },
          }, h(TrashIcon, { size: 15, color: RED }), h('span', null, '删除'))
        ) : null,
        tagTarget ? h(TagPicker, {
          key: tagTarget.item.id,
          value: tagTarget.item.tags || [],
          tags: tags,
          x: tagTarget.x,
          y: tagTarget.y,
          onCommit: function (value) { updateItem({ id: tagTarget.item.id, tags: value }); },
          onClose: function () { setTagTarget(null); setContextMenu(null); },
        }) : null,
        error ? h('div', { style: S.error, onClick: function () { showMessage(''); } }, error) : null
      )
    );
  }

  /* -------------------------------------------------------------- register */

  window.__ModuleLoader__.load({
    id: 'dsh-calendar-lite',
    factory(require) {
      const React = require('react');
      if (!React || typeof React.createElement !== 'function') {
        return { apply() {} };
      }

      h = React.createElement;
      useState = React.useState;
      useEffect = React.useEffect;
      useLayoutEffect = React.useLayoutEffect || React.useEffect;
      useMemo = React.useMemo;
      useRef = React.useRef;

      return {
        inject: ['slots'],
        apply(ctx) {
          ctx.slots.inject('sidebar.panellist', function () {
            return ctx.slots.register({
              name: 'sidebar.panellist',
              id: 'calendar-lite',
              order: 22,
              label: function () { return '日历'; },
            }, function SidebarIcon() {
              return h(CalIcon, { size: 18 });
            });
          });

          ctx.slots.inject('main', function () {
            return ctx.slots.register({
              name: 'main',
              key: 'calendar-lite',
            }, function CalendarLitePanel() {
              return h(App, null);
            });
          });

          // `@` trigger: pick one of the calendar's tags and insert `#tag` into
          // the composer, so /cltask never needs the tag typed by hand.
          const registerTagTrigger = function (scope) {
            try {
              const triggers = scope.get('inputTriggers');
              if (!triggers || typeof triggers.registerSource !== 'function') {
                console.warn('[calendar-lite] inputTriggers unavailable, tag trigger skipped');
                return;
              }
              scope.effect(function () {
                return triggers.registerSource({
                  trigger: '@',
                  name: 'calendar-tags',
                  order: -20,
                  showGroupTitle: true,
                  async candidates(session, req) {
                    const query = String((req && req.query) || '').trim().toLowerCase();
                    try {
                      const response = await fetch('/calendar-lite/tags', {
                        headers: { accept: 'application/json' },
                        credentials: 'same-origin',
                      });
                      if (!response.ok) return [];
                      const data = await response.json();
                      const list = Array.isArray(data.tags) ? data.tags : [];
                      return list
                        .filter(function (name) {
                          return !query || String(name).toLowerCase().indexOf(query) >= 0;
                        })
                        .slice(0, 20)
                        .map(function (name) {
                          return { name: String(name), label: '#' + name, description: '日历标签' };
                        });
                    } catch (error) {
                      return [];
                    }
                  },
                  onPick(pick) {
                    return { text: '#' + pick.candidate.name };
                  },
                });
              }, 'calendar-lite tag trigger');
              console.log('[calendar-lite] tag trigger registered');
            } catch (error) {
              console.warn('[calendar-lite] tag trigger registration failed:', error && error.message);
            }
          };
          if (typeof ctx.inject === 'function') {
            ctx.inject(['inputTriggers'], registerTagTrigger);
          } else {
            registerTagTrigger(ctx);
          }
        },
      };
    },
  });

  /* `h` and hooks are injected from the module factory above. */
})();
