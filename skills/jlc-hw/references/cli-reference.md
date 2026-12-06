# CLI 参考（`lceda-pro` / `easyeda-pro`）

本文件是**索引与约束摘录**，不是全文。全文以官方 AI 版文档为准，**命令/字段以本机 `--help` 与 `doc` 为准**（官方文档自己也会过期）。

## 来源

| 来源 | 位置 | 可信度 |
|---|---|---|
| 官方文档（AI 版，推荐） | <https://prodocs.easyeda.com/storage/texts/api/guide/cli-for-ai.md> | 高，但**可能滞后于本机版本** |
| 官方用户指南 | <https://prodocs.easyeda.com/> | 人读版 |
| 本机 `--help` | `lceda-pro --help` / `<子命令> --help` | **最高**（跟着装好的版本走） |
| 本机 `doc` | `lceda-pro doc api` / `doc external` / `doc format` | **最高**（API 与格式定义） |

冲突时**一律以本机输出为准**。

## 命令总表（实测 `--help` 汇总）

| 目的 | 命令 |
|---|---|
| 总览 | `lceda-pro --help` |
| 模糊搜命令 | `lceda-pro --search <keyword>` |
| 单条帮助 | `lceda-pro <command> --help` |
| 探端点 | `lceda-pro doctor` |
| 开窗口 | `lceda-pro open [--path <工程>] [--headless <bool>]` |
| 列会话 | `lceda-pro session list` |
| 关会话 | `lceda-pro session close --session <id> --destroy` |
| 强杀会话 | `lceda-pro session abort --session <id>` |
| 列扩展 | `lceda-pro functions --session <id>` |
| 运行模式 | `lceda-pro mode query` / `mode switch --target offline\|half_offline` |
| 列类 | `lceda-pro doc api` |
| 搜类/方法 | `lceda-pro doc api --search <keyword>` |
| 列方法 | `lceda-pro doc api --class-name <class>` |
| 读方法 | `lceda-pro doc api --class-name <class> --method-name <method>` |
| 看枚举 | `lceda-pro doc api --class-name <EEnum>` |
| 扩展注入 API | `lceda-pro doc external --session <id> [--class-name <group>]` |
| 查格式 | `lceda-pro doc format [--class-name <type>] [--search <kw>]` |
| 校验手写文件 | `lceda-pro format validate --file <path> [--lenient] [--no-schema] [--max-problems <n>]` |
| 执行 JS | `lceda-pro invoke --session <id> --code "…" \| --code-file <path> [--args '<json>'] [--timeout <ms>]` |
| 当 MCP 服务器 | `lceda-pro --mcp stdio` / `--mcp http --port 3030 --host 127.0.0.1 --token <t> --cors <origin>` |

## 响应信封

成功：`{"ok":true,"value":…,"logs":[],"durationMs":n}`
失败：`{"ok":false,"error":{"code":"…","message":"…"}}`

**两个例外**（只看 `ok` 会误判）：

- `invoke`：`ok:true` 只代表**代码跑完了**，业务结果看 `value`。
- `format validate`：顶层 `ok:true` 时 `value.ok` 仍可能是 `false`（发现校验错误），要看 `value.summary` / `value.problems`。

## `invoke` 契约

- 代码是**异步函数体**：直接 `await`，用 `return` 返回，返回值序列化为 JSON。
- 参数通过 `--args '{"a":1}'` 传入，代码里读 `__CLI__.args`；**只接受对象**（数组/标量被拒）。
- `--code` 受操作系统命令行长度限制（Windows 约 32 KB），超了会在启动前失败：`ENAMETOOLONG`，**没有 JSON 信封**。长代码必须用 `--code-file <path>`（`-` 表示 stdin）。
- `--timeout` 单位 ms，范围 `1–86400000`，默认 `60000`。超时后 CLI 只是**不再等**，代码仍在跑、迟到结果被丢弃。
- 权限：当前 CLI **默认已开全部权限**，不需要额外 flag 就能读写本地文件。

## 四道等待屏障（别混用）

| API | 等什么 | 什么时候用 |
|---|---|---|
| `DMT_Project.waitForReady()` | 工程树填充完成 | `createProject()` / `openProject()` 之后、回读树之前 |
| `DMT_EditorControl.waitForDocumentReady(tabId)` | 文档/标签页打开完成 | `openDocument()` 之后、操作该标签页之前 |
| `SCH_SourceDocument.waitForPersistReady({projectId,…})` | Source 数据**落盘** | Source 写入后、要读磁盘 `.esch2`/`.epcb2` 之前 |
| `SCH_Document.waitForAllDocsConsistent()` | **画布拓扑重建** | DRC / 网表 / 渲染截图之前 |

落盘与画布是两条独立链路，用错屏障会拿到旧数据；也不要用固定 sleep 代替屏障。

**`waitForReady()` 不代表新建的文档已经入树**：`createProject` / `createBoard` 返回后立刻 `getAllBoardsInfo()` 可能是**空数组**（实测板要 1–4 s 后才出现）。新建后要**轮询**目标对象出现，而不是查一次就下结论。

**`doctor.connected=true` 不代表有可用会话**：把窗口关掉后进程仍在，`doctor` 依旧 `connected:true`，但 `session list` 里的会话已是 `status:"closed"`，此时 `invoke` 无处可去。**可用性判定看 `session list` 里有没有 `status === "alive"`。**

脚本运行环境：探测/启动/体检脚本用 PowerShell 5.1+ 都行；但**传 `--args` 必须用 `pwsh` 7**——Windows PowerShell 5.1 交给原生程序时会吞掉 JSON 里的引号，CLI 直接报 `INVALID_ARGS: --args is not valid JSON`（实测）。5.1 下要么省略 `--args` 走默认值，要么改用 pwsh。

## 平台与脚本

本套件的 `*.ps1`（探测 / 启动 / 体检）**仅限 Windows + PowerShell 5.1+**；`skills/jlc-init/scripts/*.js` 在编辑器里跑，**与宿主 OS 无关，跨平台**。

macOS / Linux 上请直接敲命令，等价序列如下：

```bash
L=lceda-pro                       # 国际版是 easyeda-pro
$L doctor                          # 端点状态
$L session list                    # 找 status=alive 的会话
$L open                            # 没有会话时开一个，返回 sessionId
$L session close --session <id> --destroy   # 用完关掉自己开的会话

# 建工程 / 加板（JS 跨平台）
$L invoke --session <id> --code-file skills/jlc-init/scripts/create-project.js \
  --args '{"name":"电源模块 V2"}' --timeout 180000

# 体检
$L invoke --session <id> --code-file skills/jlc-init/scripts/check-project.js \
  --args '{"expectName":"电源模块 V2"}'
# 看返回里的 value.ok / value.failures；非 0 退出码在 bash 下不会自动给，需要自己判
```

> Windows PowerShell 5.1 传 `--args` 会吞引号（`INVALID_ARGS`），要用 `pwsh` 7；bash / zsh 没这个问题。

## 启动客户端

`lceda-pro open` 就是这个客户端的可执行文件本身——**它既能启 GUI，也能执行 CLI**；不带 `--path` 开空编辑器，`--headless true` 开隐藏窗口，返回 `sessionId`。

本套件提供幂等启动器 `scripts/launch-eda.ps1`：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/launch-eda.ps1 -Text
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/launch-eda.ps1 -Mode headless -CloseAfter
```

逻辑：找可执行文件 → 有 alive 会话就复用（不另开窗口）→ 否则 `open` → 轮询到「连通 + alive 会话」→ 返回 sessionId。`-CloseAfter` 会关掉本次启动的会话（一次性任务用）。

## 硬约束（官方 + 实测）

1. **PowerShell 抓不到 stdout**：`$x = & lceda-pro …` 与 `… > out.txt` 都是空。必须 `| Out-String`，或 `Start-Process -Wait -RedirectStandardOutput`。（官方文档 §13 亦如此写）
2. **只在工程目录内写文件**：`SYS_FileSystem` 受路径白名单约束，先 `getProjectsPaths()` 确认目标在其下。
3. **改名 / 删除类接口的返回值不可信**：实测 `modifyPcbName` 第一次返回 `true` 但名字没变（第 2 轮才落地），`deleteBoard` 返回 `false` 但板子确实没了。判据只有**回读**：发起 → 等 ≥1 s → `waitForReady` → 读回比对 → 不对就重试。
4. **客户端自动生成的文档可能改不动名**：`Schematic1` 这类自动生成原理图，`modifySchematicName` 连续返回 `false`（开图页 + 等文档就绪都做过）。需要改名时改为自建文档再改。
5. **不要调用会弹模态框的接口**：`eda.sys_Dialog.*`、`dmt_Project.copyProject`（客户端的"工程另存为"）、GUI 的另存为/导入导出。模态框会挡住编辑器，`invoke` 要等到 `--timeout` 才返回；要问用户请用宿主的提问工具。
6. **文档类 API 只作用于「当前打开的工程」**：`createProject` 新建出来的工程**不会自动切换**。`openProject(uuid)` 之后必须回读 `getCurrentProjectInfo().uuid === 目标 uuid`，否则后续 `getAllBoardsInfo` / 改名 / 删除全会落在用户正开着的工程上（已出过事故）。
7. **不要自己算引脚坐标**：用 `SCH_SourcePin.getGeometry()` / `getAllPinsByPrimitiveId()` 读回。
8. **批量分批**：一次 20–25 个元件，给超时留余量。
9. **会话卫生**：脚本里 `open` 出来的会话必须 `session close --session <id> --destroy`，否则窗口堆积；**用户自己开的会话不许关**（关掉会丢未保存编辑）。
10. **路径用正斜杠**（`C:/Users/...`），反斜杠在 shell/JSON 里易被吞。
11. **`doc format` 必须带参**：不带 `--class-name` 会 dump 整个格式命名空间（几百个类型），一次输出就打爆上下文。
12. **`doc api surface` 这种形态不存在**：`doc api` 只接受 `--search` / `--class-name` / `--method-name`，且 `--search` 与后两者互斥。

## 坐标系与单位

| 域 | 约定 |
|---|---|
| 原理图 | 单位 10 mil；原点在图纸**左下角**、Y 向上；A4 = 1170 × 825 |
| PCB | 单位 mil；`layerId` `1` = 顶层，`11` = 板框层 |
| 角度 | API 逆时针为正；原理图文件里 `COMPONENT.rotation = (360 − API 角度) % 360`，PCB 侧 `angle` 与 API 一致 |

## 构建设计的两种路线

| | 走扩展 API（`invoke`） | 直接写 `.eprj3` 文件 |
|---|---|---|
| 学习曲线 | 低 | 中（要先读格式） |
| 适合 | 交互式操作、校验、导出、自动化测试 | 批量生成、代码评审、Git 管理、AI 直接产出工程 |
| 库文档 | 编辑器内自带、可直接搜 | 必须从导出里收集 |

官方推荐混合：**API 建骨架 → 取库文档 → 脚本生成业务记录 → 写盘 → 等重载 → 验证**。

## 已知的版本差异

- 旧的 CLI 文档说 `--timeout` 上限 `1800000` ms；当前是 **`86400000`**。
- 旧文档建议 `--ext-uuid eda` 提权；当前 **默认就有权限**。
- `createProject` 的 API remarks 说"不初始化任何文档"，但官方 CLI 示例显示 create+open 后已有 `Board1/Schematic1/Pcb1`（离线 `.eprj3` 场景）。**实测在线模式下确实为空**。
  → 结论：**创建后先枚举**（`getAllBoardsInfo()` / `getAllSchematicsInfo()`），有就改名、没有再创建，不要假设。



