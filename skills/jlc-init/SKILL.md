---
name: jlc-init
description: >-
  新建嘉立创EDA（EasyEDA Pro）硬件工程。当用户要"建个新工程/新项目/开个板子"、从零开始一块电路板时使用。
  先用 ask 工具问清工程名称，再创建工程，并把原理图、PCB 按工程名称派生命名（<工程名>-SCH / <工程名>-PCB），
  全程通过 lceda-pro CLI 的 invoke 完成，最后回读校验命名是否落地。Trigger on: "新建工程", "创建工程",
  "建个项目", "开个新板子", "从零开始", "初始化工程", "new project", "create project"。
---

# jlc-init · 新建硬件工程

## 何时用

- 用户要从零做一块板，还没有工程
- 需要一块干净的空工程（只要骨架：工程 + 原理图 + PCB，不含电路）

**不做**：往已有工程里加原理图/PCB（那是 `jlc-sch` / `jlc-pcb` 的事）。
命令细节见 `jlc-hw` 的 `references/cli-reference.md`。

## 第 0 步：确认通道

```powershell
lceda-pro doctor | Out-String      # connected=false 时先 lceda-pro open，拿它返回的 session id
lceda-pro session list | Out-String
```

后续所有操作走 `lceda-pro invoke --session <id> --code-file <path>`（脚本较长时用文件，`--code` 有约 32 KB 命令行上限）。这是 CLI 唯一的写通道，**不要**改用 bridge 或扩展。

## 第 1 步：必须问工程名称（不要自己编）

用宿主的提问工具问，**一次只问这一件事**：

- DSH：`ask_user_question`，一个问题，允许自由输入（不要只给几个选项）
- 其它宿主：用对话直接问一次

要点：

- 问"新工程叫什么名字？"，并说明这个名字会同时决定原理图和 PCB 的名字
- 用户没给名字就**停下来等**，不要用 "New Project" 之类的默认名替他决定
- 拿到后 `trim`，为空则重问一次

## 第 2 步：命名规则（派生，不额外问）

设用户给的名称为 `NAME`：

| 对象 | 命名 |
|---|---|
| 工程友好名 | `NAME`（原样，可含中文） |
| 工程内部名 | 省略，交客户端派生（内部名只允许 `a-zA-Z0-9-`） |
| 原理图 | `NAME-SCH` |
| PCB | `NAME-PCB` |
| 板子（Board） | 跟随原理图名，不额外改名 |

**只有工程名称要问**，其余全部按规则派生，不要再弹问题。

## 第 3 步：创建（先枚举，再决定新建还是改名）

⚠️ 关键前提：`createProject` 的 remarks 写"不初始化任何文档"，但**实测不成立**——`createProject` + `openProject` 之后，工程里已经有 `Schematic1` / `PCB1` / `Board1`。
**所以不要假设，先枚举**：

```javascript
const NAME = '<用户给的工程名称>';

// 1. 建工程（不指定内部名，交客户端派生）
const projectUuid = await eda.dmt_Project.createProject(NAME);
if (!projectUuid) throw new Error('createProject 返回 undefined');

// 2. 打开它——新建工程不会自动成为当前工程，后续文档操作都在"当前工程"里
await eda.dmt_Project.openProject(projectUuid);
if (!(await eda.dmt_Project.waitForReady())) throw new Error('工程树未就绪');

// 3. 先枚举已有文档（不同模式不一致），有的就复用，没有才新建
const boards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
let schematics = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];

let createdSch = false, createdPcb = false;
let schUuid = schematics.length ? schematics[0].uuid : null;
let pcbUuid = pcbs.length ? pcbs[0].uuid : null;

if (!schUuid) { schUuid = await eda.dmt_Schematic.createSchematic(); createdSch = true; }
if (!pcbUuid) { pcbUuid = await eda.dmt_Pcb.createPcb(); createdPcb = true; }
if (!schUuid || !pcbUuid) throw new Error('创建原理图/PCB 失败');
if (!(await eda.dmt_Project.waitForReady())) throw new Error('工程树未就绪');

// 4. 改名：只对「已打开」的文档生效，必须先开文档并等它就绪
const schInfo = await eda.dmt_Schematic.getSchematicInfo(schUuid);
const schTab = await eda.dmt_EditorControl.openDocument(schInfo.page[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(schTab);
const schRenamed = await eda.dmt_Schematic.modifySchematicName(schUuid, NAME + '-SCH');

const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab);
const pcbRenamed = await eda.dmt_Pcb.modifyPcbName(pcbUuid, NAME + '-PCB');

// 5. 已有 Board 就不重复建（会自动关联的场合已有关联）
let boardName = null;
if (boards.length === 0) {
  boardName = await eda.dmt_Board.createBoard(schUuid, pcbUuid);
} else {
  boardName = boards[0].name || boards[0].boardName || null;
}

// 6. 回读校验（英文名可能被归一化为小写，按不区分大小写比较）
await eda.dmt_Project.waitForReady();
const s2 = await eda.dmt_Schematic.getSchematicInfo(schUuid);
const p2 = await eda.dmt_Pcb.getPcbInfo(pcbUuid);
return {
  projectUuid,
  board: boardName,
  reused: { schematics: schematics.length, pcbs: pcbs.length, boards: boards.length },
  createdSch, createdPcb,
  schRenamed, pcbRenamed,
  schName: s2 && s2.name,
  pcbName: p2 && p2.name,
};
```

方法名如有变动，先用 `lceda-pro doc api --search <关键词>` 核对，不要凭记忆改。

## 第 4 步：验收（必须成立）

- [ ] `createProject` 返回了非空 UUID
- [ ] 回读的 `schName` / `pcbName` 与 `NAME-SCH` / `NAME-PCB` **不区分大小写相等**
- [ ] 有板名（`board` 非空），且原理图/PCB 是同一块 Board 下的

任一条不成立就重试一次；仍失败则如实报告"哪一步返回了什么"，**不要声称已创建成功**。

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
