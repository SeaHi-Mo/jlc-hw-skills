---
name: jlc-init
description: >-
  新建嘉立创EDA 工程（含单页/模块化结构选择），或在已有工程里加板/加图页/删图页：一律先用 ask 问定。EN: new project, add board, add page, delete page, jlc-init
---

# jlc-init · 新建硬件工程

## 何时用

- 用户要从零做一块板，还没有工程
- 需要一块干净的空工程（只要骨架：工程 + 原理图 + PCB，不含电路）

**不做**：往已有工程里加原理图/PCB（那是 `jlc-sch` / `jlc-pcb` 的事）。
本 skill 自带所需全部文件，**不依赖其它 skill**。命令速查：`lceda-pro --help`、`lceda-pro session list`、`lceda-pro doc api --search <关键词>`。

> ## ⛔ 硬门禁：没问到工程名称，不许建
>
> 进入本 skill 后**第一件事是用提问工具问用户工程名称**，在拿到之前**不得调用** `createProject` 或任何写操作。
> 这条优先于下面所有步骤。**禁止**自己起名（`New Project`、`测试工程`、时间戳、`project-1`）——那等于替用户做了决定，用户拿到的一定不是他要的名字。
> **禁止用回复文字代替工具调用**：`ask_user_question` 会把答案在**同一轮**交回来，问完就能接着建；而写一句"请告诉我工程叫什么"会把流程拆成两轮，用户还得再发一次——这就是最常见的失败方式。
> 判定：本轮如果没有**提问工具调用记录**，整个流程算**未开始**，不能报告"已创建"。

## 第 0 步：确保客户端在运行（可自动启动）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File <本 skill 目录>/scripts/launch-eda.ps1 -Text
```

幂等：**有 alive 会话就复用，没有才启动**（默认开可见窗口；`-Mode headless` 开隐藏窗口），启动后轮询到「已连通 + 有 alive 会话」才返回。输出里会给出 `sessionId`，后续 `invoke --session <那个 id>`。

> 该脚本**仅 Windows**（PowerShell 5.1+）。macOS/Linux 用等价命令：`lceda-pro doctor` → `lceda-pro session list` → 没会话就 `lceda-pro open`。

手动等价命令（脚本不做的事就这几条）：

```powershell
lceda-pro doctor | Out-String        # 探端点
lceda-pro session list | Out-String  # 看有没有 status=alive 的会话
lceda-pro open | Out-String          # 没有就开一个，返回 sessionId
```

⚠️ **`doctor.connected=true` 不等于有可用会话**：窗口关掉后进程还在，会话会变成 `status=closed`，此时 `invoke` 无处可去。判定看 `session list` 里的 `status`。

后续所有操作走 `lceda-pro invoke --session <id> --code-file <path>`。这是 CLI 唯一的写通道，**不要**改用 bridge 或扩展。

## 第 1 步：先问工程名称 + 是否模块化（必须真的调用工具，不是打字问）

**必须发出一次提问工具调用**。在回复里写"请告诉我工程名"**不算问了**——那样用户必须再发一条消息，流程就断成两轮，这正是"单次建不成功"的成因。

一次问**两个**问题：工程名（自由输入）+ 是否分图页（二选一）。

```json
ask_user_question({
  "questions": [
    {
      "id": "project_name",
      "header": "工程名称",
      "question": "新工程叫什么名字？这个名字会同时决定原理图和 PCB 的名称（<名>-SCH / <名>-PCB）。"
    },
    {
      "id": "schematic_structure",
      "header": "原理图结构",
      "question": "这块板的原理图打算怎么组织？",
      "options": [
        { "label": "先一页起步（推荐）", "description": "只有 P1；以后要分模块再用「场景 C」逐页加，不会留空页" },
        { "label": "模块化多图页", "description": "现在就按电路模块规划；每页的模块与命名在「场景 C」逐个确认" }
      ]
    }
  ]
})
```

> 工程名那问**不传 `options`**（自由输入，避免被选项带偏）；结构那问**必须给选项**（二选一，别让用户写字）。

其它宿主：用其原生提问/表单工具；确实没有才退回文字提问，并**结束本轮**等回复。

❌ **反例（就是失败案例本身，禁止）**——只发文字、不调工具，然后结束：

> 通道已连通…… 新建工程前需要你定一个名字……请直接告诉我工程叫什么。

✅ **正例**：调用 `ask_user_question` → 同一轮拿到名称与结构 → 立刻建工程 → 回读校验 → 一张结果表。

判定规则（写死，照做）：

| 情况 | 动作 |
|---|---|
| 用户给了名称 | `trim` 后进第 2 步 |
| 用户答空串 / 只说"随便" / 跳过不答 | **再问一次**（同样用工具）；仍拿不到 → 明确告诉用户"需要工程名称才能建工程"，结束本轮 |
| 宿主没有提问工具 / 调用报错 | 用一句对话问，然后**结束本轮**等回复；不要静默降级成自己起名 |
| 只想到用文字问 | **改成调用工具**；已经用文字问出去且本轮已结束的，下一轮开头先补一次工具调用 |
| 用户开场就已经说了名字 | 不重复问，直接用，但要在最终报告里回显这个名字 |
| 结构没选 / 跳过 | 按**先一页起步**处理，并在报告里写明"按单页处理" |

### 关于"模块化"这个答案

**它只影响后续规划，不改变创建动作**——本 skill 建工程永远只建出 1 个原理图 + 1 个图页（P1），不会预先铺空页。

| 用户选择 | 创建后的动作 |
|---|---|
| 先一页起步 | 照常建，报告里不额外说明 |
| 模块化多图页 | 照常建（仍是 P1），然后在**报告里**加一行：`建议用「场景 C」按模块逐页添加，命名 <P<n>-<模块>>`；**不要**在同一轮里连着建页（模块清单此刻往往还没定，建出来就是空页） |


## 第 2 步：命名规则（派生，不额外问）

设用户给的名称为 `NAME`：

| 对象 | 命名 |
|---|---|
| 工程友好名 | `NAME`（原样，可含中文） |
| 工程内部名 | 省略，交客户端派生（内部名只允许 `a-zA-Z0-9-`） |
| 原理图 | `NAME-SCH` |
| PCB | `NAME-PCB` |
| 板子（Board） | `NAME`（改**默认板**的名称，不新建板） |

**只有工程名称要问**，其余全部按规则派生，不要再弹问题。

## 第 3 步：跑 `scripts/create-project.js`（不要自己写 JS）

工程名来自第 1 步的提问结果，通过 `--args` 传入：

```powershell
lceda-pro invoke --session <会话 id> `
  --code-file <本 skill 目录>/scripts/create-project.js `
  --args '{"name":"<用户给的工程名称>"}' `
  --timeout 180000
```

- **不要自己拼 JavaScript**。脚本里已经包含：改名回读重试、自动生成件改不动名时的兜底重建、板名最后改、图纸四项校验。
- `--timeout` 给到 `180000`：流程里有多次等待（每次改名后等 1.2 s + 工程树就绪），默认 60 s 常常不够。
- 先干跑体检（只读，不建任何东西）：

```powershell
lceda-pro invoke --session <会话 id> --code-file <本 skill 目录>/scripts/create-project.js --args '{"name":"X","dryRun":true}'
```

返回当前工程名、现有板列表、当前图页的图纸四项——用来确认环境正常。

### 返回结构

| 字段 | 含义 |
|---|---|
| `projectUuid` | 新工程 UUID |
| `boardCount` | 必须为 `1` |
| `boardName` / `schName` / `pcbName` | 回读到的最终名字 |
| `fallbackUsed` | 是否走了"自建原理图"兜底 |
| `sheet` | `symbol` / `pageSize` / `border` / `showTitleBlock` |
| `steps` | 每次 `renameVerify` 的轮次与返回值（排查用） |

失败时 `invoke` 返回 `ok:false`，`message` 带 `[phase]` 前缀（`[openProject]`、`[renamePcb]`、`[verify]`…），照 phase 定位。

### 3.1 脚本内置的两条实测铁律

| 现象 | 实测（客户端 4.1.126） |
|---|---|
| **自动生成的 `Schematic1` 改名被硬拒** | `modifySchematicName` 连续 3 轮返回 `false`（开图页、等文档就绪都做了）→ 脚本自动走兜底 |
| **改名返回值不可信** | `modifyPcbName` 第一次返回 `true` 但名字仍是 `PCB1`，第 2 轮才真正落地 |
| **新建的东西不会立刻在树里** | `createProject` / `createBoard` 返回后，`getAllBoardsInfo()` 可能还是空数组（实测：`waitForReady` 已 true，板要 1–4 s 后才出现）。**必须轮询**，脚本内置最多 10 次 × 1 s |

所以脚本里**一律「发起 → 等 → 回读 → 重试」**，`renameVerify` 最多 4 轮，只认读回的名字。

### 3.2 兜底逻辑（脚本已实现）

```
默认原理图改名失败
  → createSchematic() 新建
  → 改名（自建件第 1 轮即可成功）
  → deleteSchematic(旧)
  → createBoard(新原理图) 重绑   ← PCB 自动迁到新板，空壳板消失
```

`createBoard` 因此有两个合法用途：① 场景 B 加新板；② 这里的兜底重绑。**建工程的正常路径不用它。**

### 3.3 绝不要做的事

- ❌ 自己写一份 JS 绕过脚本（今天已经出过事故：脚本在错误的工程里改了真实项目的板名）
- ❌ 用 `copyProject` 代替改名（会弹「工程另存为」模态框，且复制出的名字是 `<原名>_copy`）
- ❌ 调用 `eda.sys_Dialog.*`（模态框挡住编辑器，`invoke` 卡到超时）
- ❌ 在板数 ≠ 1 时自动增删板 —— 应该停下来、用提问工具问用户

## 第 4 步：验收 —— 跑体检脚本，必须 exit 0

```powershell
pwsh -NoProfile -File <本 skill 目录>/scripts/check-project.ps1 -Text
```

（Windows PowerShell 5.1 也能跑，但 5.1 传不了 `--args`，只能按**当前打开的工程**检查；要指定 `-ExpectName` / `-ProjectUuid` 请用 `pwsh` 7。该包装脚本**仅 Windows**；macOS/Linux 直接 `invoke scripts/check-project.js`，看返回里的 `value.ok` 与 `value.failures`。）

体检覆盖 17 项，逐项给 ✓/✗，并打印失败项 id：

| 组 | 检查项 |
|---|---|
| 工程 | `project.exists`、`project.nameMatches`（给了期望名时） |
| 板 | `boards.count`、`board.exists`、`board.name`、`board.belongsToProject` |
| 文档 | `schematic.exists` / `.name` / `.pages`、`pcb.exists` |
| 图纸 | `sheet.symbol`（`Sheet-Symbol_A4`）、`sheet.pageSize`（`A4`）、`sheet.border`（`1`）、`sheet.titleBlockShown`（`true`）、`sheet.size`（1170×825）、`sheet.regions`（6×4） |
| 残留 | `docs.noStraySchematic`、`docs.noStrayPcb`（不该有游离文档） |

退出码：`0` = 全部通过；`1` = 有失败项。**exit 0 才算创建完成**，否则按失败项 id 定位，不要声称已创建成功。

脚本查不了的一条，仍需人工确认：

- [ ] **本轮真的调用过提问工具，且工程名来自用户**（只在文字里问过 = 未通过）
- [ ] 报告里如实说明 `fallbackUsed` 是否为 `true`

体检发现图纸类问题（`sheet.*`）：**删页重建**，不要硬改 `titleBlockData.Symbol`（它不可写）。

## 第 5 步：报告

给用户一张表，值用**回读值**（不是预期值）：

| 项 | 值 |
|---|---|
| 工程名 | 回读的工程友好名 |
| 工程 UUID | … |
| 原理图 | 回读名 |
| PCB | 回读名 |
| 板子 | … |
| 复用了已有文档 | 是/否（新建了几个） |
| 原理图结构 | 用户选的：`先一页起步` / `模块化多图页` |

若用户选的是**模块化多图页**，表格下面补一行（不要自己动手建页）：

> 当前只有 `P1`。要按模块拆页时告诉我模块名，我用「场景 C」逐页添加（命名 `<P<n>-<模块>>`）。

若实际名称与预期只差大小写，明确说"客户端把英文名归一化为小写"，不要含糊成"已改为 xxx"。

## 场景 B：在同工程里新增一块板（`createBoard` 的用途之一）

### 1. 先问新板名（硬门禁）

与工程名同规则：**必须调用提问工具**，不传 `options`，拿不到就不许往下做。禁止自己起名。

```json
ask_user_question({
  "questions": [
    { "id": "board_name", "header": "新板名称",
      "question": "新板叫什么名字？这个名字会同样决定它的原理图和 PCB 名称（<板名>-SCH / <板名>-PCB）。" }
  ]
})
```

### 2. 跑 `scripts/add-board.js`（不要自己写 JS）

```powershell
lceda-pro invoke --session <会话 id> `
  --code-file <本 skill 目录>/scripts/add-board.js `
  --args '{"name":"<用户给的新板名>"}' `
  --timeout 180000
```

约束与 `create-project.js` 相同：不自己写 JS、`--timeout 180000`、失败看 `[phase]` 前缀。
可用 `--args '{"name":"…","projectUuid":"<当前工程 uuid>"}'` 钉住目标工程，防止串工程。

脚本会做：无参 `createBoard()` → 取新板的 schematic/pcb/page → 改名（含"自动生成件改不动名"的兜底）→ 板改名 → 校验板数 +1 与图纸四项。

先干跑体检（只读）：`--args '{"name":"X","dryRun":true}'`，返回当前工程的板列表。

### 3. 验收

- [ ] 本轮调用过提问工具，板名来自用户
- [ ] 回读的 `boardName` / `schName` / `pcbName` = `BOARD` / `BOARD-SCH` / `BOARD-PCB`（不区分大小写）
- [ ] `getAllBoardsInfo()` 数量比建板前 **+1**（不是 +2：`createBoard` 无参只产生一块板）

> ⚠️ **新板自带的原理图同样是"自动生成的"**：如果它改名也被硬拒（见 3.3），用同一套兜底——`createSchematic()` 改名 → 删旧 → `createBoard(新原理图)` 重绑。别硬试。
>
> ⚠️ **实现状态**：步骤 2–6 用到的接口（`getBoardInfo` 结构、三个改名 API、异步改名需回读）均已验证；但"`createBoard()` 无参自动建一对原理图/PCB"来自官方示例，**本机未端到端实测**。首次实操时确认 `getBoardInfo` 的 `schematic`/`pcb` 是否非空；若为空，改为"先建文档再 `createBoard(schUuid, pcbUuid)`"并回来更新本节。

## 场景 C：在同一原理图下新建图页（多图页 = 多个电路模块）

> 建工程时若用户选了「模块化多图页」，就是在这里逐页落实；创建流程本身**不会**预先铺空页。

一块板常用多个图页承载不同模块（电源、主控、接口…）。**图页命名必须问用户**，不要自己起。

### 1. 一次 ask 问两件事

```json
ask_user_question({ "questions": [
  { "id": "page_module", "header": "电路模块",
    "question": "这个新图页负责哪块电路？（例如：电源、主控、接口保护、射频）" },
  { "id": "page_name", "header": "图页命名",
    "question": "图页叫什么？建议「P<序号>-<模块名>」，例如 P2-电源；也可以直接用模块名。" }
]})
```

规则：

| 情况 | 动作 |
|---|---|
| 用户给了名字 | 直接用，不重复问 |
| 只给了模块、没给名字 | 按 `P<下一个序号>-<模块>` 派生，并在报告里回显"我按规则命名为 X，可改" |
| 两个都没给 | **停下**，不许自己起名（同工程名规则） |
| 宿主没有提问工具 | 用文字问并结束本轮，别猜 |

**两个问题在一次调用里问完**，不要拆成两轮。

### 2. 跑 `scripts/add-page.js`

```powershell
lceda-pro invoke --session <会话 id> `
  --code-file <本 skill 目录>/scripts/add-page.js `
  --args '{"name":"P2-电源","module":"电源"}' `
  --timeout 120000
```

- 省略 `schematicUuid` 时要求工程里**恰好 1 个原理图**；有多个必须在 args 里指定（脚本报错时会列出可选 uuid）。
- 脚本做：重名检查 → `createSchematicPage()` → 异步入树轮询 → `modifySchematicPageName()` + 回读重试 → 图纸四项校验 → 图页数 +1 校验。
- 先干跑看现状：`--args '{"name":"X","dryRun":true}'` → 返回当前原理图的图页列表。

### 3. 验收

- [ ] `ok` 为真，`pageName` 与用户给的名字一致（不区分大小写）
- [ ] `pageCount` = 改前 **+1**
- [ ] `sheet`：`Sheet-Symbol_A4` / `A4` / `border=1` / `showTitleBlock=true`
- [ ] `pages` 列表里能看到新页，且旧页没被动过

### 坑

1. **图页名不能在同一原理图下重名**——脚本会先查并直接报错（列出已有页名）。
2. **新建后工程树异步**，立刻读常常读不到 → 脚本已轮询等待，别自己再写一遍。
3. **改名返回值不可信**，只认回读（同原理图/PCB 改名）。
4. **多图页 ≠ 多原理图**：图页挂在同一个原理图下；跨原理图请用 `add-board.js` 或直接新建原理图。

## 场景 D：删除图页（**强制 ask 确认**）

删除图页**不可逆**，所以它比其它场景多一层门禁：**先用 ask 问，拿到明确同意，才带 `confirmed:true` 调用**。脚本本身也会拒绝没有 `confirmed` 的调用（`NEED_CONFIRM`），两道闸。

### 1. 先列出现有图页（只读）

```powershell
lceda-pro invoke --session <会话 id> --code-file <本 skill 目录>/scripts/delete-page.js --args '{"dryRun":true}'
```

返回 `pages`（现有页名）、`canDelete`（只剩 1 页时为 `false`）、`needsConfirm:true`。

### 2. **必须**用 ask 工具确认

把要删的页放进**选项**里，让用户点选，同时写清后果：

```json
ask_user_question({ "questions": [
  { "id": "confirm_delete_page", "header": "删除图页",
    "question": "确认删除图页「P2-电源」？该页上的电路会被一起删除，且不可恢复。图中其余图页不受影响。",
    "options": [
      { "label": "确认删除 P2-电源", "description": "不可恢复；其余图页保留" },
      { "label": "取消", "description": "不做任何改动" } ] } ] })
```

| 规则 | 说明 |
|---|---|
| **无论用户当前口头说得多明确，都要问这一次** | "删掉 P2" 不等于确认，必须看到选项确认 |
| 用户没选 / 选了取消 | 立即停止，报告"未删除" |
| 用户一次要删多页 | **一页一问**，不要合并确认 |
| 宿主没有提问工具 | 文字问 + 结束本轮；**不许**用 `confirmed:true` 猜 |

### 3. 用户确认后执行

```powershell
lceda-pro invoke --session <会话 id> `
  --code-file <本 skill 目录>/scripts/delete-page.js `
  --args '{"name":"P2-电源","confirmed":true}' `
  --timeout 120000
```

### 4. 验收

- [ ] `ok` 为真，`deleted.name` 就是用户确认的那一页
- [ ] `pageCount` = 删前 **-1**
- [ ] `pages` 里不再有该页，其余页名原样保留

### 守卫与坑

1. **没有 `confirmed:true` 一律拒绝**（`NEED_CONFIRM`），且报错里会写明"本次未删除任何东西"。
2. **只剩 1 页时拒绝删除**——原理图至少要有一页。
3. **按名字找不到/重名**：会报错并列出可选页；重名时改用 `pageUuid`。
4. `deleteSchematicPage` 的返回值同样不可信，脚本以**回读图页列表**为准，并校验数量 -1。
5. 删的是**图页**，不是原理图；要删整个原理图用 `deleteSchematic`（后果更重，同样必须先 ask）。

## 工程级的删除 / 重命名：只能手动作业

这两件事**没有可用的 API**（见坑 7），不要反复试。直接把下面这份指引交给用户。

### 删除工程

1. 在左侧工程树里**单击选中**目标工程（选中即可，不必打开）
2. **鼠标右键** → 选择 **「工程管理」**
3. 在工程管理里点 **「删除」**
4. 回工程树确认该工程已消失（列表异步刷新，必要时刷新或重进）

### 重命名工程

1. 同样：选中工程 → **右键** → **「工程管理」**
2. 点 **「编辑」**，改成要用的名称并保存
3. 回读确认：工程树里名字已变（也可以用 CLI 侧 `getProjectInfo` 核对）

### 怎么交付给用户

- 一次只说一件事：先问"要删还是改名"，再给对应的三步。
- 步骤照抄上面的顺序（选中 → 右键 →「工程管理」→ 删除 / 编辑），**不要自创菜单路径**。
- 删除不可逆：先确认工程里没有要保留的文档；要保留就先导出（网表 / BOM / Gerber）。

## 坑

1. **`createProject` 会自动带默认文档**：实测 `createProject` + `openProject` 后工程里已有 `Schematic1` / `PCB1` / `Board1`（尽管 remarks 说"不初始化任何文档"）。**一律先枚举**——有就改名复用，没有才新建；否则会多出一套 `Schematic1_1` 之类的垃圾文档。
2. **新建工程不会自动打开**：不 `openProject` 就继续建文档，会建到上一个工程里去。
3. **改名只对已打开的文档生效**：不 `openDocument` + `waitForDocumentReady` 直接改名，返回 `false` 且没有任何报错提示。
4. **`createSchematic(boardName)` 的参数是"所属板子"**，不是原理图名；想"原理图叫 X"必须用 `modifySchematicName`。
5. **工程树是强制异步的**：创建/改名后立刻读会拿到旧值，先 `waitForReady()` 再回读。
6. **工程内部名有字符限制**（仅 `a-zA-Z0-9-`）：中文名交给客户端派生；若 `createProject` 返回 `undefined`，改用 `NAME` 的 ASCII 化结果（非 `a-zA-Z0-9-` 一律替换为 `-`，压掉连续 `-`，去首尾 `-`）再试一次。
7. **工程节点本身在 ONLINE 模式下只读**（实测，`mode query` = `ONLINE`）：

   | 调用 | 返回 | 实际效果 |
   |---|---|---|
   | `deleteProject(uuid)` | `false`（2–3 ms） | 没删 |
   | `deleteProject(名称)` | `false` | 没删 |
   | `modifyProjectFriendlyName(uuid, 新名)` | `false` | 名字没改 |
   | `modifyProjectDescription(uuid, …)` | `false` | 没改 |
   | `deleteSchematic(uuid)` / `deletePcb(uuid)` | `true` | **真的删掉了** |

   试过的变量都无效：工程是否当前打开、是否已清空、传 UUID 还是名称、等 2 s / 8 s 后复查。**文档级能改，工程级不能。**

   结论：建工程可以；**改工程名、删工程只能按上面「工程级的删除 / 重命名」指引，让用户在 GUI 里手动作业**。
   另外**不要建测试工程来验证**——删不掉会留垃圾；验证只做回读。
8. **脚本别写太长**：`--code` 受操作系统命令行长度限制（Windows 约 32 KB），超了直接 `ENAMETOOLONG` 且没有 JSON 信封。用 `--code-file`。
9. **别在 skill 里写死任何本机路径**：工程位置、客户端安装路径都由用户环境决定，需要时从用户输入或 CLI 输出里取。
10. **自动生成的文档可能改不动名**：`Schematic1` 这类客户端自动生成的原理图，`modifySchematicName` 会连续返回 `false`（实测 3 轮，开图页/等就绪都做了）。**别硬试**，直接走 3.3 兜底：自建 → 改名 → 删旧 → `createBoard` 重绑。
11. **改名/删除的返回值不可信**：`modifyPcbName` 实测第一次返回 `true` 但名字没变，第 2 轮才落地；`deleteBoard` 返回 `false` 但板子确实没了。**唯一判据是回读**——发起 → 等 ≥1 s → `waitForReady` → 读回比对 → 不对就重试，最多 4 轮。
12. **禁止用 `copyProject` 绕过"改不了名"**：`copyProject` 是"复制工程"，客户端会弹出**「工程另存为」模态框**（默认名 `<原工程名>_copy`，带"归属/工程/简介"）。它既不是改名，还会把 CLI 挂住。改名只有一条路——见下面的手动指引。
13. **禁止调用任何会弹模态框的接口**：`eda.sys_Dialog.*`（`showConfirmationMessage` / `showInputDialog` / `showSelectDialog`）、`copyProject`、以及 GUI 的"另存为/导入/导出"类操作。模态框会挡住编辑器，`invoke` 会一直等到 `--timeout` 才返回。**要问用户就用宿主的提问工具，不要在编辑器里弹窗。**

