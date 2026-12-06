---
name: jlc-sch
description: >-
  原理图设计：电源树、去耦、复位与启动配置、网表验收。EN: schematic, netlist, circuit design
---

# jlc-sch · 原理图（设计正确性）

## 何时用

- 新画或大改一张原理图
- 网表里出现莫名其妙的单端网络 / 悬空引脚
- 板子上电异常，怀疑是原理图层面接错

## 前置（缺一样就别开始）

| 依赖 | 怎么确认 | 缺了怎么办 |
|---|---|---|
| 工程已打开 | `await eda.dmt_Project.getCurrentProjectInfo()` 不为 `null` | 用 `jlc-init` 建工程，或让用户先打开 |
| 会话 alive | `lceda-pro session list` 里有 `status=alive` | 用 `jlc-hw/scripts/launch-eda.ps1` 起一个 |
| 目标原理图 uuid | `(await eda.dmt_Schematic.getAllSchematicsInfo())[0].uuid` | 多原理图时先问用户画哪一个 |
| 参考卡片 | 第 0 步门禁 exit 0 | 回 `jlc-ref` 补卡片 |

没有工程时实测表现：`getCurrentProjectInfo()` 返回 `null`、`getAllSchematicPagesInfo()` 返回 `undefined`、`getReadyState()` 为 `notLoaded`，第 1 步会直接卡死。

## 分工（重要）

| 关注点 | 去哪 |
|---|---|
| 电路设计对不对（电源、去耦、保护、配置） | **本 skill** |
| 怎么把图落到画布上（API、坐标、摆放规则） | 本 skill 下方「落图」「摆放规则」+ 本机 `lceda-pro doc api` |
| API 签名、单位、执行环境限制 | 本机 `lceda-pro doc api --search <关键词>` |

先想清楚"要画什么"，再调 API。**先画后想**的返工成本是重画整页。

## 绘图风格（强制，5 条）

违反任一条都要重画——不要"先这样，后面再改"。

### 1. 一切 EDA 操作只走 CLI

所有动作通过 `lceda-pro invoke`（`--code-file` 传脚本）完成。**不允许** GUI 手改、bridge 直连、或在扩展里手动执行：
CLI 每一步都能回读校验，手工操作既不可复现，也无法验收。

### 2. 元件与走线不得压到图框

A4 图纸 = `1170 × 825`（坐标单位 `0.01 inch`，即 297×210mm），**可用区内缩 20**：

```
x ∈ [20, 1150]     y ∈ [20, 805]
```

元件体、引脚、走线、模块矩形框**全部**落在这个范围内；右下角还有标题栏，别把电路排进去。

### 3. 每个电路模块先画非电气矩形框，名称写在框内左上角

**先框后件**：框是模块的边界，也是排版依据。

```js
const LT = 3;   // eda.ESCH_PrimitiveLineType.DOT_DASHED（点划线）

const rect = await eda.sch_PrimitiveRectangle.create(
  x, y, w, h,
  20,        // 圆角半径：属性面板的 0.2 → 20
  0,         // rotation
  null,      // color 默认
  'none',    // 无填充（保持"非电气"外观）
  2,         // 线宽
  LT,        // 点划线
  null,      // fillStyle 默认
  null       // 不绑定图页
);

await eda.sch_PrimitiveText.create(
  x + 15, y - 15, '5V 转 3V3',
  0, null, null,
  30,        // 字号：属性面板的 0.3 → 30
  false, false, false,
  1          // alignMode = LEFT_TOP（左上对齐）
);
```

| 属性 | 面板值 | API 里要写 |
|---|---|---|
| 圆角半径 | `0.2` | **`20`** |
| 线宽 | `2` | `2` |
| 线型 | 点划线 | `ESCH_PrimitiveLineType.DOT_DASHED`（= 3） |
| 字号 | `0.3` | **`30`** |
| 颜色 / 填充 / 字体 | 默认 | `null` / `'none'` / `null` |

> ⚠️ **单位换算是最容易错的地方**：API 坐标单位是 `0.01 inch`，面板显示的 `0.2`/`0.3` 是 inch，**要 ×100**。
> 实测写成 `0.2`/`0.3` 时，圆角几乎不可见、字号小到在 4096 宽导出图里完全看不见。

### 4. 电源/地图标与旁路电容（照 P1 实测样例）

P1 的 `5V 转 3V3` 是标准样例，实测抽出的符号与布局：

| 位置 | 用哪个符号 | 网络名 | 观测值 |
|---|---|---|---|
| 输入电源 | `Power-5V` | **`+5V`** | 符号在 `(x, 695)`，元件正上方 +20 |
| 输出电源 | `Power-VCC` | **`3V3`** | 同上 |
| 地（两处都是） | `Ground-GND` | **`GND`** | 符号在 `(x, 655)`，元件正下方 −20 |

调用方式（符号由网络名决定，写错网络名符号就不对；落完回读 `component.name` 核一遍）：

```js
await eda.sch_PrimitiveComponent.createNetFlag('Power', '+5V', x, 695, 0);   // → Power-5V
await eda.sch_PrimitiveComponent.createNetFlag('Power', '3V3',  x, 695, 0);   // → Power-VCC
await eda.sch_PrimitiveComponent.createNetFlag('Ground', 'GND', x, 655, 0);   // → Ground-GND
```

**旁路电容：10µF + 100nF 并联**，两组一模一样（输入一组、输出一组），垂直摆放：

| 位号 | 型号 | 容值 | LCSC | 中心 | 旋转 |
|---|---|---|---|---|---|
| C1 | CGA0402X5R106M100GT | 10µF | C6119763 | (70, 675) | 90 |
| C2 | FCC0402B104K160AT | 100nF | C5137468 | (115, 675) | 90 |
| C3 | CGA0402X5R106M100GT | 10µF | C6119763 | (305, 675) | 90 |
| C4 | FCC0402B104K160AT | 100nF | C5137468 | (350, 675) | 90 |

**轨与间距（实测坐标，可直接照抄）**：

```
电源轨 y = 695      元件中心 y = 675      地轨 y = 655      （±20）
电容旋转 90 后引脚跨 40（655 ↔ 695）
LDO 中心 (225, 685)：VIN(175,695) VSS(175,685) CE(175,675) NC(275,675) VOUT(275,695)
模块框 (20,805) 370×250；标题「5V 转 3V3」在 (35,760)，字号 30，对齐 LEFT_BOTTOM(3)
```

CE 接 `+5V`（与 VIN 同网络），不是悬空：用 `x=165` 的竖直短线在 `y=675` 引出，T 接到 `y=695` 的主干上。

### 5. 未用引脚必须打"非连接标识"，不许留空

实测 P1：LDO 的 `NC` 脚上没有导线，而是打了 **No-Connect 标识**（读回 `pins[].noConnected === true`）。
这不是装饰——它是告诉 DRC 和评审"这个脚是有意不接"，与"漏接"区分开。

```js
const r = await eda.sch_SourcePin.setNoConnect({
  projectId: proj.uuid,        // 工程 UUID
  schematicName: sch.name,     // 原理图名（工程内唯一）
  pageName: page.name,         // 图页名
  primitiveId: comp.primitiveId,
  pinId: pin.primitiveId,      // 引脚 ID，形如 "<器件id>-e18"
  noConnect: true,
});
// 返回 { ok:true, noConnect:true }；约 1 秒后用 getAllPinsByPrimitiveId 回读 noConnected 确认
```

- **No-Connect 是引脚属性，不是独立图元**：`sch_PrimitiveNoConnect` 这个命名空间**不存在**，别去找。
- 校验方式：`(await getAllPinsByPrimitiveId(pid)).find(p => p.pinName === 'NC').noConnected === true`。
- 取消用 `noConnect: false`（幂等）。

### 6. 同页多模块：第一个模块从图纸左上角起笔

- 第一个模块：`x = 20`、`y = 805`（= 825 − 20），向右下扩展
- 后续模块：按**向下（或向右）**依次排，模块之间留 **≥ 40 单位**空白
- 全部排完自查一遍：模块框有没有越界、有没有压到右下角标题栏、模块之间有没有重叠


## 第 0 步：门禁 —— 先有合格的参考卡片

**没有卡片，不开画。** 每块功能电路（电源、主控、接口保护…）都应当有 `jlc-ref` 产的参考卡片，且能过体检。

**"我只是试画一下 / 验证 API / 看看版式"不是例外**——照样要先有卡片。真的要无卡片试画，必须：
1. 只在一次性工程里画；
2. 在给用户的每一处描述里都写明"**未验证电路，仅验证版式**"；
3. 不要把它当作可用的电路交给下游。

> 反例（本 skill 自己犯过）：为了验证绘图风格直接画了一个 5V→3V3 LDO 模块，没过门禁。事后补跑 `jlc-ref` 才发现——
> `scan-cbb` 对 LDO **零候选**（库内只有降压 DC-DC），`find-datasheet` 只给参数不给应用电路，
> datasheet PDF 用 `web_fetch` 读不了（`unsupported content type`），于是"输入/输出电容取值、CE 怎么接"
> 全是凭通用知识填的。门禁补跑直接判**不通过**（4 项待验证未清）。

```powershell
pwsh -NoProfile -File <本 skill 目录>/scripts/check-card.ps1 -Path <卡片.md>
# 机器可读：-Json
```

体检 5 项，exit 0 才算过：

| 检查 | 阻断条件 |
|---|---|
| 章节齐全 | 缺「目标 / 主器件 / 来源 / 连接表 / 差异 / 未采纳 / 待验证 / 交给下游」任一 |
| 来源 | < 2 条，或全部是 T4（社区） |
| 连接表 | 为空，或有行缺「出处」（占位符 `<…>` 也算缺） |
| 主器件 | 表为空 |
| 待验证 | 有未勾选项 → 阻断，除非用户书面接受（加 `-AllowPending`） |

三档处理：

| 体检结果 | 动作 |
|---|---|
| exit 0 | 开画，按卡片的连接表逐条对照 |
| exit 1，且缺的是可补的（出处、待验证） | 回 `jlc-ref` 补卡片，不要靠记忆补 |
| 用户明确说"就凭经验画，不要卡片" | **先 ask 确认**，把"无卡片"和理由写进最终报告；不要默默跳过 |

### 画图时怎么用卡片

| 卡片字段 | 在画图阶段的作用 |
|---|---|
| `主器件` | 交给 `jlc-lib` 做三位一体校验，确认 LCSC/封装/实物尺寸 |
| `连接表` | 落图时**逐条核对**：网络名、脚号、外围参数；每条都要能在卡片里找到出处 |
| `与本项目的差异` | 差异项是改造点，画的时候重点看，别照抄参考值 |
| `待验证` | 未清项就是画图风险点，清掉或让用户接受 |
| `未采纳的方案` | 别在画图时又捡回来 |

> 卡片与画图**不一致时以卡片为准**，除非现场发现卡片错了——那就回 `jlc-ref` 改卡片并说明原因。

## 第 1 步：设计清单（画之前，纸上先过一遍）

### 1. 电源树

- 每个电源域画成一行：`输入 → 保护 → 变换 → 滤波 → 负载`，标出电压、电流、纹波要求。
- **每个域的电流预算加起来乘 1.3 以上**再选变换器件；只算典型值会过温。
- 输入保护：反接（二极管/MOS）、过压（TVS/钳位）、浪涌（保险丝/PTC）、ESD。
- 每级输出都要有测试点与储能电容，不要只靠后级去耦。

### 2. 去耦

- 每个电源引脚一颗 100nF，**物理上贴着引脚**（PCB 阶段还要复核，见 `jlc-pcb`）。
- 每组电源域至少一颗 1–10µF 储能。
- 模拟/射频域单独 LC 或磁珠隔离，别和数字共用一条。

### 3. 复位与启动配置

- 复位：上拉 + 电容 + 可选按键；复位脚有内部上拉也要看数据手册的**阻值范围**。
- 启动/BOOT 引脚、配置脚（如 `CFG`/`MODE`）：**必须显式接高或接低**，不能悬空。悬空是最常见的"新板子不进下载模式"。

### 4. 接口保护

对外接口（USB、UART、CAN、IO、天线）默认加：ESD、限流（串阻）、必要时共模/滤波。接插件进来的信号，**先保护再进芯片**。

### 5. 跨页与命名

- 跨页信号必须用网络标签，**同一网络全图同名**（大小写、下划线都算不同）。
- 中间节点不写网络名，只给对外信号起名（EDA 自动命名 `$1N2…`）。
- 全局电源/地用电源符号，不用网络标签拼。

### 6. NC 与 DNP

- 不用的引脚显式标 NC（不是"放着不管"）——评审和网表都要能区分"故意不接"与"漏接"。
- DNP 件在 BOM 里标注，不要靠"位号不贴"口头约定。

## 落图（9 步：先框后件）

> 下面每段都对着客户端 4.1.126 的 `doc api` 核过。**第 1 步的 `waitForDocumentReady`、第 7 步 `toAsync()` 自己的 `done()` 不能省**——省了要么静默失败，要么直接抛 `ReferenceError`。

```js
// 0. 前置：工程与目标原理图
const proj = await eda.dmt_Project.getCurrentProjectInfo();     // null = 没工程，别往下走
const schUuid = (await eda.dmt_Schematic.getAllSchematicsInfo())[0].uuid;

// 1. 建页 → 改名 → 打开（打开后必须等文档就绪，否则后续 create 会静默失败/挂起）
const pageUuid = await eda.dmt_Schematic.createSchematicPage(schUuid);
await eda.dmt_Schematic.modifySchematicPageName(pageUuid, 'P2-电源');
await eda.dmt_Project.waitForReady();                            // 工程树异步刷新
const tabId = await eda.dmt_EditorControl.openDocument(pageUuid);
await eda.dmt_EditorControl.waitForDocumentReady(tabId);

// 2. 画模块框 + 名称（风格第 3 条；第一个模块在 x=20, y=805）
//    面板的 0.2 圆角 → 20；0.3 字号 → 30
const rect = await eda.sch_PrimitiveRectangle.create(20, 805, 380, 260, 20, 0, null, 'none', 2, 3, null, null);
await eda.sch_PrimitiveText.create(35, 790, '5V 转 3V3', 0, null, null, 30, false, false, false, 1);

// 3. 放件（dev 来自 lib_Device.search；create 返回**对象**，里面有 primitiveId）
const hits = await eda.lib_Device.search('0603WAF6802T5E');
const dev = { libraryUuid: hits[0].libraryUuid, uuid: hits[0].uuid };
const comp = await eda.sch_PrimitiveComponent.create(dev, x, y, undefined, 0, false, true, true);
const cId = comp.primitiveId;          // ← 不是字符串返回值！后面所有 API 都用它

// 4. 读引脚 —— 后面所有坐标都来自这里，绝不假设符号尺寸
const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(cId);
// 每项形如 { x, y, pinNumber, pinName, rotation, pinLength, pinType, noConnected, ... }
// 需要 side/bodyBBox 时用（注意还要 projectId）：
// await eda.sch_SourcePin.getGeometry({ projectId, primitiveId: cId })

// 5. 写线（中间节点不传 net）
await eda.sch_PrimitiveWire.create([x1, y1, x2, y2]);

// 6. 网络标签 / 电源地符号（GND 用数字地；模拟地写 AGND）
await eda.sch_PrimitiveAttribute.createNetLabel(x, y, 'VCC_3V3');
await eda.sch_PrimitiveComponent.createNetFlag('Ground', 'GND', x, y, 0);          // 数字地
await eda.sch_PrimitiveComponent.createNetFlag('AnalogGround', 'AGND', x, y, 0);   // 模拟地
await eda.sch_PrimitiveComponent.createNetFlag('Power', 'VCC_3V3', x, y, 0);

// 7. 位号（get([id]) 返回数组；toAsync 之后 await 它自己的 done()）
const prim = (await eda.sch_PrimitiveComponent.get([cId]))[0];
const a = prim.toAsync();
a.setState_Designator('R101');
await a.done();

// 8. 标题栏（showTitle / showValue 必填布尔，缺一抛 INVALID_PARAM）
await eda.dmt_Schematic.modifySchematicPageTitleBlock(true, {
  Version: { showTitle: false, showValue: true, value: 'V1.0' },
});

// 9. 验收（见下面「验收」一节：网表 + 目视 + 出界自查）
```

### 电源/地符号的朝向（`createNetFlag` 的 rotation）

| flag 类型 | `rotation = 0` | 要反过来 |
|---|---|---|
| `Power` | 朝上（引脚在下方） | `180` |
| `AnalogGround` | 朝下（引脚在上方） | `180` |

`90 / 270` 在 API 里**没有定义**，别用；放反不会报错，但引脚位置错，表现为悬空或压到相邻引脚。

## 摆放规则（R1–R6）

只讲相对关系，尺寸一律**现场实测**（引脚跨度、文字宽度都从 API 读回，不套经验值）。

| # | 规则 | 判断标准 |
|---|---|---|
| R1 | **一行一链**：同一条信号通路的元件排成一条水平轴，方向统一 | 一条链上所有元件的引脚 y 重合 |
| R2 | **能对接就不画线**：相邻元件引脚直接相接 | 元件之间没有多余线段 |
| R3 | **只为三种情况拉开**：文字会压盖、要留分支点、要给标签让位 | 每处间距都能说出理由 |
| R4 | **分支件同侧悬挂**：旁路/下拉/滤波件挂在主链同一边，方向一致 | 所有分支件在链的同一侧 |
| R5 | **共用分支点**：分支件的连接点直接落在主链节点上 | 分支处只有一个交点，主干上没有为分支拐的弯 |
| R6 | **文字不压盖是硬约束**：间距下限由位号/参数的文字宽度决定 | 两两相邻元件，位号与位号、值与值都不叠字 |

> 一句话：**先让引脚能对接、分支能共用节点、同类能对齐；实在放不下才因为文字而松开。**

## 图纸与标题栏：一律 `Sheet-Symbol_A4`

所有图页优先用图纸元件 **`Sheet-Symbol_A4`**（A4 = `1170 × 825`，单位 10 mil；边框分区 6×4；标题栏在右下）。

- 新建页面后**必须校验**：`titleBlockData.Symbol.value === 'Sheet-Symbol_A4'`、`Page Size === 'A4'`、`Border === '1'`（边框）、`showTitleBlock === true`（明细表）。
- **边框与明细表默认就是启用的，不许关**；写明细项时 `modifySchematicPageTitleBlock` 的第一个参数**必须传 `true`**，传 `false` 会把标题栏关掉。
- **不对就删页重建**，不要硬改——`Symbol` 不是可写明细项（写未知 key 抛 `INVALID_PARAM`）。
- 标题栏只填可写项：`Version` / `Company` / `Drawed` / `Reviewed` / `Part Number` / `Size`（**写 `Size`，读 `Page Size`**）。
- `@Project Name`、`@Schematic Name`、`@Page Name`、`@Page No`、`@*.Date` 是派生只读——想改标题栏上的名字，去改**原理图名或工程名**。
- 每项写入必须带 `showTitle` / `showValue`（布尔），缺一抛 `INVALID_PARAM`。

完整字段表与实测回读样例（本 skill 自带）：`references/schematic-sheet.md`。

## 验收（不通过不许进 PCB）

**A. 网表**（推荐 manufacture 接口；`sch_Netlist.getNetlist` 已标记 deprecated）

```js
// 刚改完图：先等画布重建，否则可能导到旧网表
await eda.sch_Document.waitForAllDocsConsistent();
const file = await eda.sch_ManufactureData.getNetlistFile('netlist', 'Protel2');
const text = await file.text();
```

- 关键引脚逐个核对：该接的接上、该隔离的隔离。
- 列出**所有单端网络**（只有一个端点）与悬空引脚，逐个判读：`故意 NC` / `漏连`。判读结论要写下来，不能"看着像没问题"。

**B. 电源域闭环**：每个电源域从源头到负载能连续走通，没有开路、没有跨域串接。

**C. 目视**（程序说通了不算通）

```js
const png = await eda.sch_ManufactureData.getPngFile('page', { width: 4096 });
await eda.sys_FileSystem.saveFileToFileSystem('D:/out/page.png', png, undefined, true);
```

- **多图页时导出的是 ZIP，不是 PNG**（实测文件头 `50 4B`）。里面每页一张：
  `SCH_<原理图名>_<序号>-<图页名>_<日期>.png`，解压后按图页名取你要的那张（例：`SCH_SCHTEST-SCH_2-P2-5V转3V3_2026-12-06.png`）。
- 单图页才是 PNG。所以"存成 .png 却打不开"先看文件头，别怀疑导出失败。
- **不要用 `sys_FileSystem.saveFile`**：它会弹保存对话框，CLI 下没人点——本 skill 禁用模态框接口。
- `saveFileToFileSystem` 需要外部交互权限；无头窗口调 `invoke` 时加 `--ext-uuid eda`。写不出去就如实说"没做目检"，不要假装看过。

**D. 风格自查**（对照「绘图风格 6 条」逐条过）

- [ ] 每个电路模块都有矩形框，名称在框内左上角
- [ ] 框：圆角 **20**、线宽 **2**、**点划线**、无填充；名称字号 **30**
- [ ] 所有元件/走线/框都在可用区内（`x ∈ [20,1150]`，`y ∈ [20,805]`），没压图框与右下标题栏
- [ ] 电源用 `Power`/`+5V`、`3V3`，地用 `Ground`/`GND`（模拟地才用 `AnalogGround`/`AGND`）
- [ ] 旁路按 10µF + 100nF 成对并联，垂直摆放，上接电源轨、下接地轨
- [ ] **每个未用引脚都打了非连接标识**（回读 `noConnected === true`），没有留空的脚
- [ ] 同页多模块时，第一个从 `x=20, y=805` 起笔，模块间距 ≥ 40

## 坑

1. **`createNetLabel` 会自动延伸 20–30 单位引线**，落点附近有别的网络就直接短路。标签放引出线末端并留空。
2. **导线穿过引脚 = 与该引脚短接**。竖放的地电容尤其危险。
3. **交叉 ≠ 连通，共享端点才连通**：两条线十字交叉默认**不连**；只有形成共享端点（T 型接头）才连。反过来说，**同一网络拆成多段 WIRE、即使端点相同也不连通**；共线的相邻段会被合并，拆长线要分次调用并验证。
4. **大改版式别挪图元，删页重建**（`deleteSchematicPage` + `createSchematicPage`）。
5. **单次 invoke 默认 60s**（`--timeout` 默认 60000 ms）：按 ~60 个图元操作一批，超时前主动拆成 2–3 批。
6. **位号是"全工程唯一"，不是页内唯一**：第 2 页写 `setState_Designator('C101')` 而第 1 页已有 C101 时，系统会**静默改成 `C1`**（实测）。按页分段编号（第 1 页 `R101/C101`，第 2 页 `R201/C201`），改完用网表核对位号。
7. **两脚无源件有固定朝向**：0° 时 `pins['1']` 在左、`pins['2']` 在右。接反就把电容**串进信号通路**——网表里"都连上了"，实际直流断路。布线前先读引脚再决定 1/2 脚接哪边。
8. 位号不设置 → 网表无法核对 → 后面所有阶段都在猜。

