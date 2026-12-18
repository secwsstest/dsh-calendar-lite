# 从滴答清单迁移任务（给 Agent 的执行指引）

> 这份文档写给**用户自己的 AI agent**：用户说「帮我把滴答清单的任务迁到这个日历插件」时，你照这里做即可。**先看下一节选路**：普通用户走 A（插件里点按钮，什么都不用装）；A 走不通或用户想让你办时走 B（你用脚本，在 DSH 运行时就能直接导入，写完让用户刷新页面或重开 DSH）。

## 0. 先选路：A 还是 B

**A · 插件内置「从滴答清单导入」（默认推荐，普通用户）**

- 让用户打开：**设置 → 数据 → 从滴答清单导入**（点一下按钮，后面都不用他操心）；
- 插件宿主自己去找滴答库：`%APPDATA%\Tick_Tick\TickTick.db` 等常见位置 + 注册表里滴答的安装目录；找到几个就列几张卡片（路径 + 共多少条、已完成/未完成）；
- 用户点某张卡片的「**开始导入**」→ 插件自己备份 `calendar-lite.db` 再写入 → 弹「已导入 N 条，备份在 …」；
- 找不到库时会弹「没找到」，有「重新扫描」和「选择 TickTick.db 文件…」（系统文件选择框，点选即可，不用输路径）；
- **不用退 DSH、不用终端、不用 python**；重复点是安全的（按钮会禁用，且按 external_id 去重，第二次显示已存在）。
- 你（agent）要做的：把上面这三行路径告诉用户，等他点完；之后用 `calendar_query` 复核。

**B · agent 用脚本（兜底）**

以下情况走 B：A 的按钮不可用（旧插件版本）；用户滴答数据在非常规位置自动找不到；用户想要 `--only-done` / `--skip-undone-before` 这类筛选；或者用户直接对你说「帮我迁」。

B 的流程见第 3 节。脚本**可以在 DSH 运行时直接写入**（SQLite WAL 多连接并发是安全的，宿主每次请求都重新查库）；写完让用户刷新 DSH 页面（或重开 DSH）就能看到。不需要退出 DSH。

## 0.1 目标与结果

把滴答清单桌面版里的本地任务（标题、日期、标签、完成状态、**完成时间**、备注）导入 `dsh-calendar-lite`，完成时间原样保留（摘要 / 周报的口径依赖它）。

- 只读滴答的库，不联网、不上传；
- 只写给 `calendar-lite.db`，写之前自动备份；只 add，不删不改已有数据；
- 幂等：重复运行只会导没导过的。

## 1. 两个库在哪

**源：滴答清单桌面版（Windows）的本地库**

- `%APPDATA%\Tick_Tick\TickTick.db`（明文 SQLite，只读打开）
- 表 `TaskModel`：`title` / `content` / `tag`（JSON 数组字符串，如 `["公司项目"]`）/ `status`（0 未完成、2 已完成、-1 已放弃）/ `completedTime` / `createdTime` / `startDate` / `dueDate` / `deleted`（非 0 为回收站）
- **文件不存在**：说明这台机器没装滴答桌面版或没登录过 → 告诉用户先装桌面版并登录一次；**不要**去抓手机 App / 网页的数据（库里没有）。

**目标：dsh-calendar-lite 的库**

- 默认 `%USERPROFILE%\.dsh\storages\calendar-lite\calendar-lite.db`（若设了 `DSH_HOME` 环境变量则在其下 `storages\calendar-lite\`）
- 前提：插件**已安装**，且已经在 DSH 里**打开过一次日历**（这样库和表已经建好）
- 不确定路径：让用户打开插件「设置 → 数据」看「数据位置」；或看 `%USERPROFILE%\.dsh\storages\calendar-lite\`

## 2. 脚本

仓库里的 [`scripts/import-dida.py`](../scripts/import-dida.py)（Python 3，只用标准库）。

- **默认是预览（dry-run）**：只读两个库、打印统计，不写任何东西；
- 加 `--apply` 才写：**DSH 在运行时也能写**——直接加 `--force` 即可（SQLite WAL 多连接并发安全，已实测：DSH 开着导入 2001 条成功）；不加 `--force` 时若发现 DSH 在运行会拒绝（退出码 2）——那时要么加 `--force`，要么先退出 DSH 再跑。写入流程：用 SQLite 在线备份 API 备份目标库到 `<calendar-lite.db 所在目录>\backups\calendar-lite.pre-dida-import-<时间戳>.db` 并做 integrity_check → 在一个事务里写入；
- 写完让用户刷新 DSH 页面（或重开 DSH）即可看到新任务（宿主每次请求都重新读库，没有内存缓存）；
- 幂等键：`items.source = 'dida'` + `items.external_id = 滴答任务 id`；已存在就跳过；
- 退出码：`0` 成功；`2` 被拒绝（缺库 / DSH 在运行 / 参数不对）。

选项：

| 选项 | 作用 |
|---|---|
| `--ticktick-db PATH` | 指定滴答库路径（默认 `%APPDATA%\Tick_Tick\TickTick.db`） |
| `--calendar-db PATH` | 指定目标库路径（默认 `<DSH_HOME>\storages\calendar-lite\calendar-lite.db`） |
| `--apply` | 真正写入（不加则只是预览） |
| `--json` | 输出 JSON 摘要（`ok / mode / ticktickRows / skipped / willImport / done / undone / byYear / tags / samples`；apply 后另有 `inserted / backup`） |
| `--only-done` | 只导已完成任务 |
| `--skip-undone-before YYYY-MM-DD` | 未完成且日期早于该日的跳过 |
| `--force` | 允许在 DSH 运行时直接写入（**推荐**——SQLite WAL 多连接并发安全，已实测成功） |
| `--wait-for-shutdown` | 旧方案，**不推荐**：DSH 退出时会连带结束它启动的子进程，等待窗口会被一起关掉、导入不会执行（实测 2026-12-18） |
| `--pause-at-end` | 结束时停住等按回车（只在旧等待窗口方案里用；`--json` 时不生效） |

## 3. 照这样做

**① 找 python 和脚本**

- python：优先 DSH 自带的 `%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`；没有再用 PATH 里的 `python`。
- `import-dida.py` 依次找：
  1. 手上有插件源码仓库：`<仓库根>\scripts\import-dida.py`；
  2. 插件安装目录（desktop 等 profile）：`%USERPROFILE%\.dsh\profiles\<profile>\node_modules\dsh-calendar-lite\scripts\import-dida.py`（0.2.0 起 npm 包内含 `scripts/`）；
  3. 都没有：从 GitHub 下载到临时目录 —— `https://github.com/secwsstest/dsh-calendar-lite/blob/main/scripts/import-dida.py`（raw：`https://raw.githubusercontent.com/secwsstest/dsh-calendar-lite/main/scripts/import-dida.py`）。

下面用 `<PY>` 表示 python 的完整路径、`<SCRIPT>` 表示 `import-dida.py` 的完整路径。**用完整路径跑，不要依赖当前目录**（在任意目录都能跑）。

**② 预览（dry-run）**

```
& "<PY>" "<SCRIPT>" --json
```

（cmd 里是 `"<PY>" "<SCRIPT>" --json`）

看返回：

- `ok: true` → 读 `willImport / done / undone / byYear / tags / skipped`；
- `willImport` 为 0 且 `skipped.already > 0` → 之前已经导过，直接告诉用户「已导入过，不需要再导」；
- `error: ticktick_db_missing` → 告诉用户要先装/登录滴答桌面版；
- `error: calendar_db_missing` → 让用户先在 DSH 里装好 dsh-calendar-lite 并打开一次日历，再退出 DSH 后重试。

**③ 把预览给用户看**（将导入多少条、已完成/未完成、年份分布、标签），**等用户确认**。

**④ 执行导入**（DSH 开着就行，不用退出——SQLite WAL 多连接并发是安全的，实测 DSH 运行时导入 2001 条成功）

```
& "<PY>" "<SCRIPT>" --apply --json --force
```

看返回：`ok: true`、`mode: "apply"`、`inserted`（本次新增条数）、`backup`（备份路径）、`skipped`（已存在/已删除等跳过数）。

- `error: dsh_running` → 没加 `--force`；加上重跑，或者退出 DSH 后再 `--apply`；
- 其它 `error` → 把 `message` 原文告诉用户。

**⑤ 让用户刷新 DSH 页面（或重开 DSH），然后你复核**

- 用 `calendar_query` 按刚导入的某个标题查（`{ "keyword": "<标题片段>" }`）能查到；总量用 `{ "countOnly": true }` 的数字与 `inserted` 对得上；
- 界面上：日历格里能看到历史任务（已完成显示为打钩的灰色条目），摘要页的本周数字会变多。

**⑥ 向用户汇报**：导入了多少条（已完成/未完成）、按年份分布、备份文件在哪。

## 4. 回滚

1. 完全退出 DSH；
2. 把备份覆盖回 `calendar-lite.db`，并删掉旧的 WAL/SHM：

```
copy "<backup 路径>" "<calendar-lite.db 路径>"
del "<calendar-lite.db 路径>-wal" "<calendar-lite.db 路径>-shm"
```

3. 重新打开 DSH。

## 5. 字段映射（核对用）

| 滴答 `TaskModel` | 我们的 `items` / `item_tags` | 说明 |
|---|---|---|
| `title`（空则取 `content` 第一行） | `title` | 截到 200 字 |
| `content` | `note` | 原文，不改 |
| `tag`（JSON 数组字符串） | 标签名 → `tags` 表 + `item_tags` | 去空、去重 |
| `status = 2` | `done = 1`；其余（0）= 未完成 | |
| `completedTime` | `done_at` | 存 `YYYY-MM-DDTHH:MM:SS`（本地时间）；缺失时用 `date` 当天 12:00 |
| `startDate` → `dueDate` → `createdTime` | `date` | 取第一个有效日期的 `YYYY-MM-DD`（本地） |
| `createdTime` | `created_at` | |
| `id` | `external_id`（`source='dida'`） | 幂等键 |
| `deleted ≠ 0` | 不导 | 回收站里的 |
| `status = -1` | 不导 | 已放弃 |
| 习惯 / 打卡 | 不导 | 插件没有习惯 / 重复任务 |

## 6. 不要做

- 不要写 `TickTick.db`（只读）；不要改滴答的数据；
- 不要相信“退出 DSH 后等窗口自动导入”的旧方案——DSH 退出会连带结束它启动的子进程，等待窗口会跟着消失、什么都没导；直接在 DSH 运行时用 `--apply --json --force` 就行；
- 写完要提醒用户**刷新页面 / 重开 DSH** 才看得到（前端是页面加载时拉的列表，宿主读库没问题）；
- 不要用「导出 CSV 再贴给模型」来搬全量（会丢 doneAt / 标签）；
- 不要把备份文件或数据库提交进 git / 发给别人（里面是用户的任务数据）；
- 不要手工 `DELETE FROM items`（要清就回滚备份）。

## 7. 常见问题

- **找不到 `TickTick.db`**：滴答必须是桌面版且登录过；手机版 / 网页版没有这个本地库。
- **一退出 DSH，导入窗口就没了 / 没导入成功**：这是旧 `--wait-for-shutdown` 方案的问题（DSH 退出会结束它启动的子进程）；改用 `--apply --json --force` 在 DSH 运行时直接导。
- **滴答刚更新过版本 / 条数比预期少**：滴答更新版本后本地库可能被重建、只剩少量任务（实测 8.2.7.1 更新后只剩 115 行）。请让用户**先打开滴答清单，把日历往上滚到最老一年**（或等它同步完）——它会把云端历史按需拉回本地，然后再预览/导入。退出滴答、重启电脑不会清掉已拉回的数据（已实测）。
- **导入后界面看不到**：确认 DSH 重启过；看「已完成」里有没有；日历每格只显示 3 条，多的点 `+N`。
- **重复跑脚本**：安全，已导入的按 `external_id` 跳过。
- **子任务 / 评论 / 优先级 / 提醒**：不导——插件没有这些字段。
- **备份在哪**：`<calendar-lite.db 所在目录>\backups\calendar-lite.pre-dida-import-<时间戳>.db`。
