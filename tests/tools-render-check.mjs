// dsh-calendar-lite 工具渲染离线验收：只跑 output.render / presentCall，不碰数据库。
// 用法: node tools-render-check.mjs
import { TOOL_DEFS } from '../index.js';

const CASES = [
  {
    name: 'calendar_add',
    args: { title: '政务云系统11月渗透测试复测', date: '2026-12-07', tags: ['安全相关'] },
    value: { ok: true, item: { id: 'c1', title: '政务云系统11月渗透测试复测', date: '2026-12-07', done: false, doneAt: null, tags: ['安全相关'] } },
  },
  {
    name: 'calendar_add',
    args: { title: '电信8-10月付款', date: '2026-11-26', done: true, doneAt: '2026-11-26', tags: ['公司项目'] },
    value: { ok: true, item: { id: 'c2', title: '电信8-10月付款', date: '2026-11-26', done: true, doneAt: '2026-11-26', tags: ['公司项目'] } },
  },
  {
    name: 'calendar_add_many',
    args: { items: [{ title: 'A' }, { title: 'B' }] },
    value: {
      ok: true,
      imported: 2,
      items: [
        { title: '移动8-10月付款', date: '2026-12-04', done: false, tags: ['公司项目'] },
        { title: '联通8-10月付款', date: '2026-12-04', done: false, tags: ['公司项目'] },
      ],
    },
  },
  {
    name: 'calendar_query',
    args: { from: '2026-12-01', to: '2026-12-10' },
    value: {
      ok: true,
      count: 3,
      byTag: {},
      items: [
        { id: 'a', title: '万邦设备终验', date: '2026-12-07', done: false, doneAt: null, tags: ['公司项目'] },
        { id: 'b', title: '政务云系统12月渗透测试', date: '2026-12-07', done: false, doneAt: null, tags: ['安全相关'] },
        { id: 'c', title: '算力上报', date: '2026-12-03', done: true, doneAt: '2026-12-03', tags: ['其他事项'] },
      ],
    },
  },
  {
    name: 'calendar_query',
    args: { groupByTag: true, limit: 2 },
    value: { ok: true, count: 18, byTag: { 公司项目: 16, 技术支持: 1, 安全相关: 1 }, items: [] },
  },
  {
    name: 'calendar_update',
    args: { id: 'a', date: '2026-11-26', done: true },
    value: { ok: true, item: { id: 'a', title: '电信8-10月付款', date: '2026-11-26', done: true, doneAt: '2026-11-26', tags: ['公司项目'] } },
  },
  {
    name: 'calendar_remove',
    args: { id: 'a' },
    value: { ok: true, item: { id: 'a', title: '电信8-10月付款', date: '2026-11-26', done: true, doneAt: '2026-11-26', tags: ['公司项目'] } },
  },
  {
    // includeDeleted 混合结果：回收站那条要带 [回收站] 前缀，否则两条文本无法分辨
    name: 'calendar_query',
    args: { keyword: '电信8-10月', includeDeleted: true },
    value: {
      ok: true,
      count: 2,
      byTag: {},
      items: [
        { id: 'a', title: '电信8-10月付款', date: '2026-11-26', done: true, doneAt: '2026-11-26', tags: ['公司项目'], deleted: false },
        { id: 'b', title: '电信8-10月付款', date: '2026-11-26', done: true, doneAt: '2026-11-26', tags: ['公司项目'], deleted: true },
      ],
    },
  },
  {
    // 删除结果里已经有「已移入回收站」，不应再叠一个 [回收站] 前缀
    name: 'calendar_remove',
    args: { id: 'b' },
    value: { ok: true, item: { id: 'b', title: '电信8-10月付款', date: '2026-11-26', done: true, doneAt: '2026-11-26', tags: ['公司项目'], deleted: true } },
  },
];

let fail = 0;
for (const c of CASES) {
  const tool = TOOL_DEFS.find((t) => t.name === c.name);
  if (!tool) {
    console.log(`[MISS] ${c.name} 未找到`);
    fail += 1;
    continue;
  }
  console.log(`\n=== ${c.name} args=${JSON.stringify(c.args)} ===`);
  if (typeof tool.output?.render !== 'function') {
    console.log('  [render] 缺失');
    fail += 1;
  } else {
    const blocks = tool.output.render(c.args, c.value) || [];
    for (const b of blocks) console.log('  ' + String(b.text).replace(/\n/g, '\n  '));
  }
  if (typeof tool.presentCall === 'function') {
    console.log('  [card] ' + JSON.stringify(tool.presentCall(c.args)));
  } else {
    console.log('  [card] （无 presentCall）');
  }
}
console.log(`\n共 ${CASES.length} 例，缺失 ${fail} 例`);
process.exit(fail ? 1 : 0);
