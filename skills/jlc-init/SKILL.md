---
name: jlc-init
description: >-
  新建嘉立创EDA 工程，或给已有工程新增一块板：先用 ask 问名称 → 建好并把板/原理图/PCB 按名派生。EN: new project, create project, add board, jlc-init
---

# jlc-init · 新建硬件工程

## 何时用

- 用户要从零做一块板，还没有工程
- 需要一块干净的空工程（只要骨架：工程 + 原理图 + PCB，不含电路）

**不做**：往已有工程里加原理图/PCB（那是 `jlc-sch` / `jlc-pcb` 的事）。
命令细节见 `jlc-hw` 的 `references/cli-reference.md`。

> ## ⛔ 硬门禁：没问到工程名称，不许建
>
> 进入本 skill 后**第一件事是用提问工具问用户工程名称**，在拿到之前**不得调用** `createProject` 或任何写操作。
> 这条优先于下面所有步骤。**禁止**自己起名（`New Project`、`测试工程`、时间戳、`project-1`）——那等于替用户做了决定，用户拿到的一定不是他要的名字。
> **禁止用回复文字代替工具调用**：`ask_user_question` 会把答案在**同一轮**交回来，问完就能接着建；而写一句"请告诉我工程叫什么"会把流程拆成两轮，用户还得再发一次——这就是最常见的失败方式。
> 判定：本轮如果没有**提问工具调用记录**，整个流程算**未开始**，不能报告"已创建"。

## 第 0 步：确认通道

```powershell
lceda-pro doctor | Out-String      # connected=false 时先 lceda-pro open，拿它返回的 session id
lceda-pro session list | Out-String
```

后续所有操作走 `lceda-pro invoke --session <id> --code-file <path>`（脚本较长时用文件，`--code` 有约 32 KB 命令行上限）。这是 CLI 唯一的写通道，**不要**改用 bridge 或扩展。

## 第 1 步：先问工程名称（必须真的调用工具，不是打字问）

**必须发出一次提问工具调用**。在回复里写"请告诉我工程名"**不算问了**——那样用户必须再发一条消息，流程就断成两轮，这正是"单次建不成功"的成因。

DSH 写法——**不传 `options`**，强制自由输入，避免用户被选项误导：

```json
ask_user_question({
  "questions": [
    {
      "id": "project_name",
      "header": "工程名称",
      "question": "新工程叫什么名字？这个名字会同时决定原理图和 PCB 的名称（<名>-SCH / <名>-PCB）。"
    }
  ]
})
```

其它宿主：用其原生提问/表单工具；确实没有才退回文字提问，并**结束本轮**等回复。

❌ **反例（就是失败案例本身，禁止）**——只发文字、不调工具，然后结束：

> 通道已连通…… 新建工程前需要你定一个名字……请直接告诉我工程叫什么。

✅ **正例**：调用 `ask_user_question` → 同一轮拿到名称 → 立刻建工程 → 回读校验 → 一张结果表。

判定规则（写死，照做）：

| 情况 | 动作 |
|---|---|
| 用户给了名称 | `trim` 后进第 2 步 |
| 用户答空串 / 只说"随便" / 跳过不答 | **再问一次**（同样用工具）；仍拿不到 → 明确告诉用户"需要工程名称才能建工程"，结束本轮 |
| 宿主没有提问工具 / 调用报错 | 用一句对话问，然后**结束本轮**等回复；不要静默降级成自己起名 |
| 只想到用文字问 | **改成调用工具**；已经用文字问出去且本轮已结束的，下一轮开头先补一次工具调用 |
| 用户开场就已经说了名字 | 不重复问，直接用，但要在最终报告里回显这个名字 |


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

## 第 3 步：创建工程，然后改名（改名要回读，不能信返回值）

新工程自带 **1 块默认板**，板下自带 **1 个原理图 + 1 个 PCB + 1 个图页**。

### 3.1 两条实测铁律

| 现象 | 实测（客户端 4.1.126） |
|---|---|
| **自动生成的 `Schematic1` 改名被硬拒** | `modifySchematicName` 连续 3 轮返回 `false`（开图页、等文档就绪都做了）→ 必须走 3.3 的兜底 |
| **改名返回值不可信** | `modifyPcbName` 第一次返回 `true` 但名字仍是 `PCB1`，第 2 轮才真正落地 |

结论：**改名一律「发起 → 等 → 回读 → 重试」，不看返回值**。回读是唯一判据。

### 3.2 完整脚本

```javascript
const NAME = '<用户给的工程名称>';
const sleep = (ms) => new Promise(r => eda.sys_Timer.setTimeoutTimer('t' + Math.random(), ms, r));
const waitTree = async () => { if (!(await eda.dmt_Project.waitForReady())) throw new Error('工程树未就绪'); };
const openDoc = async (uuid) => {
  const t = await eda.dmt_EditorControl.openDocument(uuid);
  await eda.dmt_EditorControl.waitForDocumentReady(t);
};

// 改名 + 回读校验：不信返回值，只信读回的名字
async function renameVerify(label, readName, renameFn, expect, rounds = 4) {
  const returns = [];
  for (let i = 1; i <= rounds; i++) {
    if (((await readName()) || '').toLowerCase() === expect.toLowerCase()) {
      return { label, ok: true, round: i - 1, name: await readName(), returns };
    }
    returns.push(await renameFn());        // 返回值只记录，不作为判据
    await sleep(1200);                     // 异步落地延迟
    await waitTree();
    if (((await readName()) || '').toLowerCase() === expect.toLowerCase()) {
      return { label, ok: true, round: i, name: await readName(), returns };
    }
  }
  return { label, ok: false, name: await readName(), returns };
}

// 1. 建工程并打开
const projectUuid = await eda.dmt_Project.createProject(NAME);
if (!projectUuid) throw new Error('createProject 返回 undefined');
await eda.dmt_Project.openProject(projectUuid);
await waitTree();

// 2. 枚举默认板
const boards0 = (await eda.dmt_Board.getAllBoardsInfo()) || [];
if (boards0.length !== 1) throw new Error('预期 1 块默认板，实际 ' + boards0.length + ' 块');
const board0 = await eda.dmt_Board.getBoardInfo(boards0[0].name);
let schUuid = board0.schematic.uuid;
const pcbUuid = board0.pcb.uuid;
const pageOf = async (u) => (await eda.dmt_Schematic.getSchematicInfo(u)).page[0].uuid;

// 3. 原理图改名：先试默认件，被硬拒再走兜底
await openDoc(await pageOf(schUuid));
let schResult = await renameVerify(
  'sch',
  async () => (await eda.dmt_Schematic.getSchematicInfo(schUuid)).name,
  () => eda.dmt_Schematic.modifySchematicName(schUuid, NAME + '-SCH'),
  NAME + '-SCH'
);

let fallbackUsed = false;
if (!schResult.ok) {
  // —— 兜底（实测有效）：自建原理图改名第 1 轮就成功 → 删旧的 → 重新绑板 ——
  fallbackUsed = true;
  const oldSchUuid = schUuid;
  const newSchUuid = await eda.dmt_Schematic.createSchematic();
  if (!newSchUuid) throw new Error('createSchematic 失败');
  await waitTree();
  await openDoc(await pageOf(newSchUuid));
  schResult = await renameVerify(
    'sch',
    async () => (await eda.dmt_Schematic.getSchematicInfo(newSchUuid)).name,
    () => eda.dmt_Schematic.modifySchematicName(newSchUuid, NAME + '-SCH'),
    NAME + '-SCH'
  );
  if (!schResult.ok) throw new Error('原理图改名失败（自建件也未落地）');
  schUuid = newSchUuid;
  await eda.dmt_Schematic.deleteSchematic(oldSchUuid).catch(() => false);
  await waitTree();
  // 重新绑板：PCB 会迁到新板，空壳的旧板随之消失
  await eda.dmt_Board.createBoard(schUuid);
  await waitTree();
}

// 4. PCB 改名（返回值不可信，靠回读；实测第 2 轮才落地）
await openDoc(pcbUuid);
const pcbResult = await renameVerify(
  'pcb',
  async () => (await eda.dmt_Pcb.getPcbInfo(pcbUuid)).name,
  () => eda.dmt_Pcb.modifyPcbName(pcbUuid, NAME + '-PCB'),
  NAME + '-PCB'
);
if (!pcbResult.ok) throw new Error('PCB 改名未落地');

// 5. 板改名（放最后，前面的兜底可能已经换了板）
const boards1 = (await eda.dmt_Board.getAllBoardsInfo()) || [];
const oldBoardName = boards1[0].name;
const readBoardName = async () => {
  try { const b = await eda.dmt_Board.getBoardInfo(NAME); return b ? b.name : null; } catch (e) { return null; }
};
const boardResult = await renameVerify(
  'board', readBoardName, () => eda.dmt_Board.modifyBoardName(oldBoardName, NAME), NAME
);

// 6. 回读最终结果
await waitTree();
const final = (await eda.dmt_Board.getAllBoardsInfo()) || [];
const fb = final[0];
return {
  projectUuid,
  boardCount: final.length,
  boardName: fb && fb.name,
  schName: fb && fb.schematic && fb.schematic.name,
  pcbName: fb && fb.pcb && fb.pcb.name,
  fallbackUsed,
  steps: { sch: schResult, pcb: pcbResult, board: boardResult },
};
```

方法名如有变动，先用 `lceda-pro doc api --search <关键词>` 核对，不要凭记忆改。

### 3.3 什么时候会走兜底

| 情况 | 动作 |
|---|---|
| 默认原理图能改名 | 直接改名，`fallbackUsed=false`，最省事 |
| 默认原理图**硬拒**（返回 `false` 且回读 3–4 轮不变） | 走兜底：`createSchematic()` → 改名 → `deleteSchematic(旧)` → `createBoard(新原理图)` → 空壳板消失 |
| `getAllBoardsInfo()` 不是恰好 1 块 | **停下来用提问工具问用户**，不要自行创建或删除 |

> `createBoard` 因此有两个合法用途：① 场景 B 给已有工程加新板；② 这里的兜底重绑。**建工程的正常路径不用它。**

## 第 4 步：验收（必须成立）

- [ ] **本轮真的调用过提问工具，且拿到的名称来自用户**（不是自己填的；只在文字里问过 = 未通过）
- [ ] `createProject` 返回了非空 UUID
- [ ] 回读的 `boardName` / `schName` / `pcbName` 与 `NAME` / `NAME-SCH` / `NAME-PCB` **不区分大小写相等**
- [ ] 最终 `getAllBoardsInfo()` 数量 = **1**（走了兜底也只剩 1 块，空壳板已消失）
- [ ] 图页校验（用 `getSchematicPageInfo(pageUuid)`，不要从 `getSchematicInfo` 里取）：`titleBlockData.Symbol.value` = **`Sheet-Symbol_A4`**，`Page Size` = `A4`，`Border` = `'1'`（边框启用），`showTitleBlock` = `true`（明细表显示，字段在 page 顶层）。见 `jlc-hw/references/schematic-sheet.md`；图纸不对就删页重建，别硬改。**边框与明细表都默认启用，不要关。**
- [ ] 报告里如实说明 `fallbackUsed` 是否为 `true`

前四条任一不成立 → 重试一次；仍失败则如实报告"哪一步返回了什么、回读到什么"，**不要声称已创建成功**。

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

### 2. 建板并改名

```javascript
const BOARD = '<用户给的新板名>';

// 1. 无参建板：系统自动建一对原理图/PCB 并挂到新板下，返回自动生成的板名
const autoName = await eda.dmt_Board.createBoard();
if (!autoName) throw new Error('createBoard 返回 undefined');
if (!(await eda.dmt_Project.waitForReady())) throw new Error('工程树未就绪');

// 2. 取这一套的 uuid
const b = await eda.dmt_Board.getBoardInfo(autoName);
const schUuid = b.schematic && b.schematic.uuid;
const pcbUuid = b.pcb && b.pcb.uuid;
const pageUuid = b.schematic && b.schematic.page && b.schematic.page[0] && b.schematic.page[0].uuid;
if (!schUuid || !pcbUuid || !pageUuid) throw new Error('新板缺少原理图/PCB/图页');

// 3. 先改原理图（改名只对已打开的文档生效）
const t1 = await eda.dmt_EditorControl.openDocument(pageUuid);
await eda.dmt_EditorControl.waitForDocumentReady(t1);
const schRenamed = await eda.dmt_Schematic.modifySchematicName(schUuid, BOARD + '-SCH');
await eda.dmt_Project.waitForReady();

// 4. 再改 PCB
const t2 = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady(t2);
const pcbRenamed = await eda.dmt_Pcb.modifyPcbName(pcbUuid, BOARD + '-PCB');
await eda.dmt_Project.waitForReady();

// 5. 最后改板名（改名异步提交，中间不 waitForReady 第二次会返回 false）
const boardRenamed = await eda.dmt_Board.modifyBoardName(autoName, BOARD);
await eda.dmt_Project.waitForReady();

// 6. 回读
const after = await eda.dmt_Board.getBoardInfo(BOARD);
return { boardRenamed, schRenamed, pcbRenamed,
  boardName: after && after.name,
  schName: after && after.schematic && after.schematic.name,
  pcbName: after && after.pcb && after.pcb.name };
```

### 3. 验收

- [ ] 本轮调用过提问工具，板名来自用户
- [ ] 回读的 `boardName` / `schName` / `pcbName` = `BOARD` / `BOARD-SCH` / `BOARD-PCB`（不区分大小写）
- [ ] `getAllBoardsInfo()` 数量比建板前 **+1**（不是 +2：`createBoard` 无参只产生一块板）

> ⚠️ **新板自带的原理图同样是"自动生成的"**：如果它改名也被硬拒（见 3.3），用同一套兜底——`createSchematic()` 改名 → 删旧 → `createBoard(新原理图)` 重绑。别硬试。
>
> ⚠️ **实现状态**：步骤 2–6 用到的接口（`getBoardInfo` 结构、三个改名 API、异步改名需回读）均已验证；但"`createBoard()` 无参自动建一对原理图/PCB"来自官方示例，**本机未端到端实测**。首次实操时确认 `getBoardInfo` 的 `schematic`/`pcb` 是否非空；若为空，改为"先建文档再 `createBoard(schUuid, pcbUuid)`"并回来更新本节。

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

