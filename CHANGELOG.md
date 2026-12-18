# 更新记录

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)；本文件写法参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.2.0] - 2026-12-18

### 新增

- 把使用惯例写进插件本身，不再只依赖本机的长期记忆：
  - `cltask` skill 增补「写入前先查重（含已完成；最近几个月 + 未来已预记条目）」「标题沿用最近同类条目」「相对日期推算惯例（星期用代码验算，下周取次周周一，下个月取月初，多笔付款约 7 天间隔，没写日期记今天并说明）」「查待办口径：列出当月、上个月及逾期未完成的，更远未来不逐条列，按主题查历史照常全列」；
  - `calendar_query` 的 description 补上待办汇报口径与 `done=false` 用法；`calendar_add` / `calendar_add_many` 的 description 补「写前先查重」；
  - skill 的 description 补「写入前先查重」；日期示例里的固定年份改成「按当前年份」。
- README 新增「安装」一节（桌面版：「插件」页 → 右上角「+ 添加插件」→ 搜 dsh-calendar-lite）；原「功能」与新增的使用说明合并为「功能与使用」一节（日历视图 / 任务视图 / 摘要 / 搜索 / 回收站 / 设置 / 用 AI 记查写 / 常见问题），内嵌三张界面截图；`/cltask` 与 `@` 选标签并入其中；「兼容性与升级」精简为面向使用者的三句（技术细节留在 CHANGELOG）。
- 新增「从滴答清单迁移」：`docs/migrate-from-ticktick.md`（给 Agent 的执行指引：先选路 A 插件按钮 / B 脚本兜底）与 `scripts/import-dida.py`（通用迁移脚本：默认 dry-run，`--apply` 才写；只读 TickTick.db，写前用 SQLite 在线备份 API 备份 calendar-lite.db；按 external_id 幂等；保留 doneAt / 标签 / 备注；在 DSH 运行时加 `--force` 即可直接导入——SQLite WAL 多连接并发，实测成功；旧的 `--wait-for-shutdown` 等待窗口方案会被 DSH 退出连带结束，已标注不推荐）；README 加对应小节；`scripts/` 已加入 npm `files`。
- 设置 → 数据新增「**从滴答清单导入**」：宿主自动探测滴答本机数据库（`%APPDATA%\Tick_Tick`、`%LOCALAPPDATA%`、注册表里滴答安装目录等），预览条数（共 X 条、已完成 / 未完成）后由用户确认；找不到时可从文件选择框选 `TickTick.db`；导入由宿主完成（自动备份 → 事务写入 → 结果提示），不退出 DSH、不需 agent；按钮在请求期间禁用，导入按 external_id 幂等（重复点不会翻倍）。新增宿主路由 `POST /calendar-lite/dida-scan`、`POST /calendar-lite/dida-import`。

## [0.1.9] - 2026-12-17

### 安全

- 6 个 HTTP 路由（state / mutate / summary / tags / open-data-dir / refresh-holidays）全部声明 `auth: 'required'`，接入 DSH 的 webServer 路由准入；
- `engines.dsh` 下限由 `>=0.2.1-rc.2` 提升为 `>=0.2.3-0`（`auth` 字段自 0.2.3 起支持；0.2.1/0.2.2 仍可继续用 0.1.8）；
- 去掉了 awesome-dsh-plugin 收录条目上的「未接入 DSH 路由准入」披露提示（随条目更新 PR 一并处理）。

## [0.1.8] - 2026-12-16

### 变更

- `icon.svg` 换成新 logo 的矢量版：蓝色圆角框（右上带缺口）+ 3×3 浅蓝格 + 下中橙色格；
- `package.json` 增加 `repository` 字段，让 npm 包与 GitHub 仓库正确关联；
- 新增 `screenshots.json` 与 `docs/screenshots/` 四张界面截图、`docs/icon-180.png`（市场卡片图标与截图声明，供 awesome-dsh-plugin 收录使用）。

## [0.1.7] - 2026-12-16

### 修复

- 详情面板修改标题 / 备注后**点空白处不保存**：关闭详情前先让输入框失焦触发 `onBlur` 提交，再卸载面板；
- 给详情面板增加卸载兜底提交（`dirty` 标记 + 最新值 ref），并给三处渲染加 `key={item.id}`，避免切换任务时把改动写到错误的任务上；
- 点 ×、右键菜单、点格子新建、删除 / 清空回收站等关闭入口统一走同一关闭逻辑（先保存再关）。

## [0.1.6] - 2026-12-14

### 变更

- 兼容范围放宽到 DSH `0.3.x`：`engines.dsh` 由 `>=0.2.1-rc.2 <0.3.0-0` 改为 `>=0.2.1-rc.2 <0.4.0-0`；
- 启动时输出兼容探测日志（`compat probe: webServer=… tools=…`）：大版本调整服务或工具注册接口时，日志里能直接看到 `tools=missing`，不必等到功能静默失效才发现；
- README「兼容性与升级」补充 DSH 0.3.0 中与本插件相关的三处变更（工具注册接口、客户端产物结构、`@` 新增插件引用用途）。

## [0.1.5] - 2026-12-11

### 新增

- `calendar_summary` 工具：按固定口径统计某个时间范围（今天 / 本周 / 上周 / 本月 / 上月 / 自定义…），已完成按「完成时间的本地日期」命中范围（上周排期、本周才勾掉的任务算本周），未完成按任务日期命中，回收站条目不计；支持标签三态与状态筛选，`format: "text"` 直接产出可粘贴的回顾文本；
- `POST /calendar-lite/summary` 路由：摘要页改为调用与工具完全相同的计算，界面上的数字和 agent 汇报的数字不会再打架；
- `tests/summary-check.mjs`：覆盖「上周任务本周完成算本周」「回收站不计」「自定义范围」「标签/状态筛选」「周一 / 周日起算」等边界。

### 变更

- 摘要页的完成时间改为后端换算好的本地日期展示，跨午夜不再差一天；
- 「每周起始日」设置会同步写入 SQLite 供宿主统计使用；老用户页面加载时自动补同步一次。

### 修复

- 摘要页此前在浏览器里自己过滤，与 agent 侧的统计口径可能不一致。

## [0.1.4] - 2026-12-08

### 修复

- `calendar_query` 的渲染输出补上每条任务的 `id`，agent 才能接着调用 `calendar_update` / `calendar_remove`。

## [0.1.3] - 2026-12-08

### 新增

- agent 工具的输出改为人类可读文本（如 `已记录：○ 标题 — 12月8日（周一） #标签`），不再回吐原始 JSON；
- 写操作工具（新增 / 批量新增 / 修改 / 删除）带 `presentCall` 卡片，界面上能看出 agent 动了数据；
- `calendar_query` 新增 `includeDeleted` 参数：默认不含回收站，置 `true` 时把已删除条目一并返回，并给它们加 `[回收站]` 前缀；
- 测试脚本：`tests/schema-subset-check.mjs`（按 DSH 支持的 schema 子集自检工具定义）、`tests/tools-render-check.mjs`（9 例渲染回归）。

### 变更

- 日历库新增组合索引 `(deleted, date, sort_order)` 与 `(deleted, done, date)`，「未删除＋日期范围」和「未完成待办」两条查询不再需要临时排序；
- 连接参数补 `busy_timeout=5000`、`synchronous=NORMAL`，多个进程同时打开数据库时不再直接报 `SQLITE_BUSY`；
- 任务详情面板的正文颜色由 `#6B7280` 加深为 `#374151`，长备注更易读。

### 修复

- `calendar_query` 会把回收站条目一起返回，导致同标题同日期的两条被误判成重复任务。

## [0.1.2] - 2026-12-07

### 修复

- 详情面板的长标题改为自动增高 textarea，超长标题完整折行显示；
- 摘要页引用父作用域变量导致崩溃（改为通过 props 传递 `summaryRange`）。

## [0.1.1] - 2026-12-04

### 新增

- 点击顶部月份标题弹出年月快速跳转浮层：12 个月按钮、当前月高亮、`‹`/`›` 翻年、`○` 回本月，已加载范围内瞬时跳转；
- 输入 `@` 选择日历标签并把 `@查询` 替换成 `#标签名`；README 补充使用说明与截图。

### 修复

- 点「今天」或跳转月份时预留星期栏高度，首行不再被遮住。

## [0.1.0] - 2026-12-04

首个版本。

- 连续多月滚动的月历：点日期格新建、点圆圈完成、点任务条看详情，标签分类，回收站软删除；
- 任务 / 摘要 / 搜索视图切换，数据只存本机 SQLite；
- 零第三方依赖、无构建步骤（宿主 `index.js` + 前端 `client.js`）；
- `/cltask`：用一句话把工作记进日历；
- 兼容性说明与加载失败提示（DSH 缺失对应能力时只提示，不拖垮宿主）；
- 首次发布到 npm。
