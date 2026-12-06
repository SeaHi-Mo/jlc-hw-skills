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

## 绘图风格（分两层，别混）

依据：同一图页两个真实模块（`5V 转 3V3` 与 `Type-C 电源输入`）对比得出。
**两个模块都成立的**才进第 1 层；只在一个模块出现的进第 2 层。

### 第 1 层：通用约束（两模块都验证过）

| 参数 | 规则 | 实测证据 |
|---|---|---|
| 网格 | 坐标落在 **5 单位**格点 | 两模块全图坐标 GCD = 5 |
| 模块框 | 圆角 **20**、线宽 **2**、点划线、无填充 | A/B 两框参数完全相同 |
| 标题 | 字号 **30**、左对齐（`LEFT_BOTTOM`=3）、位置 = **(框左+15, 框顶−45)** | A：(35,760) ← (20,805)；B：(420,760) ← (405,805) |
| 模块框尺寸 | **不固定**，随内容（A 370×250，B 300×365） | 两模块不同 |
| 模块间距 | 横向相邻模块边框留 **15** | B.x=405 = A.x(20)+A.w(370)+15 |
| 两脚件跨距 | 0402 类符号引脚跨 **40**（横放竖放一样） | 电容竖放 655↔695；电阻横放 575↔615；ESD 竖放 700↔740 |
| 元件间距 | **没有标准值**：唯一硬约束是"器件不重合 + 文字不压盖"。A 用 45、B 用 40 只是这两处的结果，不是规则 | 见下方「画完怎么核对」 |
| 符号锚点 | 落在**该网络的连接点**上：引脚坐标，或导线端点 | A 全在引脚；B 的 GND(615,535) 在导线端点 |
| **符号位置** | 电源在模块**上缘**、地在**下缘**、输出电源在**右缘**；一律**朝外**，且**不得被元件与走线围成的环路包住** | 见下方「电源/地符号的摆放位置」 |
| 符号朝向 | **朝接线方向**，四向都会出现（0/90/180/270） | B 的 7 个 GND：180×1、90×5、270×1 |
| 器件旋转 | 由引脚方向决定，不是固定值 | LDO 0、电容 90、USB 180、ESD 90、电阻 0 |
| 走线 | 水平/垂直直角；不穿器件体、不穿引脚 | 两模块均无斜线 |
| 位号 | 类型缩写+序号（`LDO1`/`C1`/`R3`/`U3`/`D4`/`USB1`），全工程唯一 | 两模块合并后无重号 |
| 未用引脚 | 必须 No-Connect | A：LDO1.NC；B：USB1.SBU1、SBU2 |
| 电源符号 | **一律用 `Power` 类符号**（`createNetFlag('Power', <网络名>)`），语义只由**网络名**承载；子类型（`Power-VCC`/`Power-5V`…）不强制，但同图要统一 | 规范：不换类别，只改名 |
| 地符号 | 一律 `Ground-GND`（模拟地才用 `AnalogGround`/`AGND`） | 两模块共 12 个地符号，全是 GND |
| 网络命名 | 见下表「电源网络命名」 | 规范 |

#### 电源网络命名

| 电源来源 | 网络名 | 符号 |
|---|---|---|
| USB 电源正输入 | **`VBUS`** | `VCC` |
| 电池 | **`VBAT`** | `VCC` |
| 可调宽压 DC 输入 | **`VIN`** | `VCC` |
| 内部固定轨（5V / 3.3V 等） | `+5V` / `3V3`（沿用电压名） | `VCC` |

- **一律用 `Power` 类符号**（`createNetFlag('Power', …)`），语义由**网络名**承载；具体子类型（`Power-VCC` / `Power-5V` …）不强制。
- **同一张图里保持同一种**：别一会儿 `Power-VCC` 一会儿 `Power-5V`，看起来像两种电源。
- 不要自造 `VIN5V` 这类名字——按上表的来源命名。
- 判断依据是"电从哪来"：插 USB 叫 `VBUS`，接电池叫 `VBAT`，接宽压 DC 叫 `VIN`；过了一级稳压之后的轨才用电压名。

```js
// 三种输入，同一符号，只差网络名
await eda.sch_PrimitiveComponent.createNetFlag('Power', 'VBUS', x, y, rot);   // USB
await eda.sch_PrimitiveComponent.createNetFlag('Power', 'VBAT', x, y, rot);   // 电池
await eda.sch_PrimitiveComponent.createNetFlag('Power', 'VIN',  x, y, rot);   // 宽压 DC
await eda.sch_PrimitiveComponent.createNetFlag('Power', '3V3',  x, y, rot);   // 内部轨
```


### 第 2 层：电路样例（换电路就作废）

**A. `5V 转 3V3`（LDO 电源）**

| 项 | 值 |
|---|---|
| 器件 | ME6211C33M5G-N(C82942) + 10µF(C6119763)×2 + 100nF(C5137468)×2 |
| 结构 | 输入组 C1/C2 → LDO → 输出组 C3/C4 |
| 电源轨/地轨 | y=695 / y=655，元件中心 y=675 |
| 框 | (20,805) 370×250 |
| 网络名 | `+5V`、`3V3`、`GND`（内部轨沿用电压名；符号用 Power 类即可） |
| 接法 | CE 与 VIN 同网络；NC 打非连接标识 |

**B. `Type-C 电源输入`（接口保护）**

| 项 | 值 |
|---|---|
| 器件 | TYPE-C16PIN(C393939, rot 180) + 5.1k×2(C25905) + ESD 阵列×2(C20615805) + ESD 二极管(C111566) |
| 结构 | 连接器 → CC 上下拉 → ESD → 端口中转 |
| 框 | (405,805) 300×365 |
| 网络名 | **应为 `VBUS`**（当时画的是 `VIN5V`，按命名规范不合规）；地 `GND` |
| 端口 | 跨模块信号用 `Netport-OUT` / `Netport-BI`，直接贴在引脚上 |
| 地符号 | 7 个，朝向随接线变化（90° 为主） |

> 对比结论：**框参数、标题参数、网格、跨距、间距下限、NC 规则**是通用风格；
> **框尺寸、坐标、器件、容值、网络名**属于具体电路。

### 电源/地符号的摆放位置

**硬规则：符号必须露在电路轮廓之外，不能被元件与走线围成的环路包住。** 埋在电路中间的电源/地符号是不合格的。

| 符号 | 放哪 | 朝向 | 引线 |
|---|---|---|---|
| 电源（`+5V` / `GND` 以外的进线） | 模块**上缘** | 朝上 `rot=0`，引脚朝下接电路 | 从连接点向上引 20–40 |
| 输出电源（`VBUS` / `VIN`） | 模块**右缘**或下缘外侧 | 朝外（横置或朝下） | 从连接点向外引 20–40 |
| 地 `GND` | 模块**下缘** | 朝下 `rot=0`，引脚朝上接电路 | 从连接点向下引 20–40 |

**正电源可以横放**：必要时把符号连名称一起**顺时针转 90°**，贴到右缘朝外。

| 方向 | `rotation` |
|---|---|
| 朝上（默认） | `0` |
| 朝左 | `90` |
| 朝下 | `180` |
| **朝右（顺时针 90°）** | **`270`** |

实测：P1 里 `VBUS` 有两个符号，`(310,590) rot=270` 横放朝右、`(1100,680) rot=0` 朝上——
**同一网络允许多个朝向**，各自朝外即可，不必全页统一方向。名称随符号旋转后仍保持横排可读。

```js
await eda.sch_PrimitiveComponent.createNetFlag('Power', 'VBUS', x, y, 270);  // 横放朝右
```


同一个模块里：**电源类集中在上/右，地集中在下**，不要东一个西一个。

正例（正确）：`+5V` 在 Q1 正上方露顶、`VBUS` 从漏极横线向右伸出、`GND` 在 C7 正下方露底——三个都朝外。

反例（错误）：`VBUS` 被夹在 `R3` 与 `Q1` 之间的回路里，上下都是走线，符号被"包裹"住了。

**"线框"指元件与走线围成的轮廓，不是模块的虚线矩形框。** 电源/地符号**可以**位于模块矩形框内（贴着上/下边缘），只要没有被电路包住、且朝外。

判定方法（目视，一次看一个符号）：

1. 从符号沿"朝外"的方向拉一条视线，能不能不穿过任何元件或走线就出到电路外？能 → 合格。
2. 符号是否落在某个由元件/走线围成的闭合环里？在 → 不合格，挪到该环外缘。
3. 符号的引脚是否朝向电路内部？否 → 不合格（放反了）。

### 同组同网络，共用一个符号

**同一功能组里，同网络的引脚用短导线串起来，整组只放一个符号。** 不要每颗电容都配一个 GND。

实测 P1（A 模块，输入组 C1/C2、输出组 C3/C4）：

| 组 | 引脚串接 | 只放的符号 |
|---|---|---|
| 输入 GND | `C2-1(115,655)` → `C1-1(70,655)` | `Ground-GND` @ **(70,655)** |
| 输入 +5V | `C2-2(115,695)` → `C1-2(70,695)` → 主干 | `Power-5V` @ **(70,695)** |
| 输出 3V3 | `VOUT(275,695)` → `C3-2(305,695)` → `C4-2(350,695)` | `Power-VCC` @ **(350,695)** |
| 输出 GND | `C3-1(305,655)` → `C4-1(350,655)` | `Ground-GND` @ **(350,655)** |

符号总是落在**组的外缘那一端**，朝外；中间成员靠导线串过去，不重复放符号。

**"相近"怎么判**：看是不是**同一功能组**（同为输入滤波、同为输出滤波、同一上拉/下拉组），不是单纯按距离。
参考尺度：C1↔C2 = **45**，这个间距内的同组器件就该共用符号。

三条边界：

- **不同功能组不要共用**——即使画得近，也各自放符号，否则图上看不出分组。
- **不要为共用而拉长线**：跨行、跨模块的共用会把走线拉乱，宁可多放一个符号。
- 串接只连**同一个网络**的引脚；串到别的网络就是短路。

### 画完怎么核对间距（没有标准值，只有检查）

**不要套"间距 ≥ N"这种常数**。间距由"放得下、不压字"决定，所以必须**画完核对**，两步都要做：

**第 1 步：几何自查（脚本，能判的只有"重合/越界/零长线"）**

```powershell
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/check-layout.js `
  --args '{"pageName":"P1"}' --timeout 90000
```

返回：

| 字段 | 含义 | 合格 |
|---|---|---|
| `overlaps[]` | 器件（含电源/地符号）bbox 真重叠（相切不算） | 空 |
| `outOfSheet[]` | 越出可用区 `x∈[20,1150] y∈[20,805]` | 空 |
| `zeroLengthWires` | 零长线段数（贴合处工具自动生成，无电气意义） | 越少越好，需知道有几段 |
| `textOverlap` | 固定返回 `NOT_CHECKED` | —— |

**第 2 步：目视（文字压盖只能人眼看）**

导 PNG（多图页是 zip，见验收 C），逐模块看三件事：

1. 位号/参数/网络名**有没有互相压字**；
2. 元件**有没有贴着**看着挤（脚本判"不重叠"但视觉上已经贴死）；
3. 符号（电源/地/端口）有没有**压在导线上**或指向不明。

> 脚本说"无重叠"只是**必要条件**，不是通过。目视这一步不能省——这正是"程序说通了不算通"。

### 已知的画面瑕疵（照抄时别学）

B 模块有 **11 段零长导线**（点列为 `x,y,x,y`，如 `[660,500,660,500]`），出现在"端口直接贴引脚"的位置。
这是工具在引脚贴合时自动生成的，不是画错的线，但会让人误以为有走线（`check-layout.js` 会数出来）。
**更干净的做法**：端口/符号与引脚贴合即可，不必再补零长线；若已产生，删掉不影响连通性（端点仍重合）。

## 绘图顺序（框先画，电路后画）

**框和标题不含电气内容，不必等 `jlc-ref`。** 可以先把版面搭好，卡片到了再填电路。

| 阶段 | 动作 | 需要卡片？ |
|---|---|---|
| S1 建页 | `createSchematicPage` + 改名 + `openDocument` + `waitForDocumentReady` | ❌ 不需要 |
| S2 **框 + 标题** | 非电气矩形 + 模块名（风格第 3 条） | ❌ **不需要**，随时可画 |
| S3 参考 | `jlc-ref`：扫模块 / 查规格书 / 写卡片 | —— |
| S4 门禁 | `check-card.ps1` 必须 exit 0 | ✔ 就是这一步 |
| S5 器件与连线 | 放件、读引脚、写线、标签、位号、NC | ✔ 必须有卡 |
| S6 验收 | 网表 + `check-layout.js` + 导图目视 | —— |

好处：S2 先落地，能立刻看出模块区域够不够、和邻模块挤不挤；等卡片的时间不浪费。

> 唯一例外：**没有卡片时，S5 一步都不能做**。框和标题可以画，器件、连线、电源地符号都不行。

## 第 0 步：门禁 —— 先有合格的参考卡片

**没有卡片，不画电路。** 每块功能电路（电源、主控、接口保护…）都应当有 `jlc-ref` 产的参考卡片，且能过体检。

范围要说清：门禁管的是**电气内容**（器件/连线/电源地符号）；**非电气矩形框与模块名不受限制**（见上面 S2）。

**"我只是试画一下 / 验证 API"不是例外**——只要画了器件和连线，就得先有卡。真要无卡试画，必须：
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

> 顺序可按「绘图顺序」拆成两段跑：**第 1–2 步（建页 + 框 + 标题）不需要卡片**，可以先做完；
> 第 3 步起（放件）必须有通过门禁的卡片。
>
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

// 6. 网络标签 / 电源地符号
//    电源一律 VCC 符号，只改网络名：USB=VBUS / 电池=VBAT / 宽压 DC=VIN / 内部轨=3V3
await eda.sch_PrimitiveAttribute.createNetLabel(x, y, '3V3');
await eda.sch_PrimitiveComponent.createNetFlag('Ground', 'GND', x, y, 0);          // 数字地
await eda.sch_PrimitiveComponent.createNetFlag('AnalogGround', 'AGND', x, y, 0);   // 模拟地
await eda.sch_PrimitiveComponent.createNetFlag('Power', '3V3', x, y, 0);           // 内部轨
// 接 USB 输入时写：createNetFlag('Power', 'VBUS', x, y, 0)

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
- [ ] 电源符号一律 **`Power` 类**且同图统一，网络名按来源：USB=`VBUS`、电池=`VBAT`、宽压 DC=`VIN`、内部轨=`+5V`/`3V3`
- [ ] 地一律 `Ground`/`GND`（模拟地才用 `AnalogGround`/`AGND`）
- [ ] 旁路按 10µF + 100nF 成对并联，垂直摆放，上接电源轨、下接地轨
- [ ] **每个未用引脚都打了非连接标识**（回读 `noConnected === true`），没有留空的脚
- [ ] 跑过 `check-layout.js`：`overlaps` 为空、`outOfSheet` 为空（间距无固定值，只判不重合）
- [ ] 导过 PNG 并**目视**：位号/参数/网络名不互相压字，元件不贴死，符号不压线
- [ ] **每个电源/地符号都朝外、且不在元件与走线围成的闭合环内**（可以位于矩形框内）
- [ ] 同功能组内同网络的引脚**只放一个符号**，其余用短导线串接（不要每颗电容配一个 GND）
- [ ] 同页多模块时，第一个从 `x=20, y=805` 起笔；相邻模块边框留 **15**（实测两模块的间距）

## 坑

1. **`createNetLabel` 会自动延伸 20–30 单位引线**，落点附近有别的网络就直接短路。标签放引出线末端并留空。
2. **导线穿过引脚 = 与该引脚短接**。竖放的地电容尤其危险。
3. **交叉 ≠ 连通，共享端点才连通**：两条线十字交叉默认**不连**；只有形成共享端点（T 型接头）才连。反过来说，**同一网络拆成多段 WIRE、即使端点相同也不连通**；共线的相邻段会被合并，拆长线要分次调用并验证。
4. **大改版式别挪图元，删页重建**（`deleteSchematicPage` + `createSchematicPage`）。
5. **单次 invoke 默认 60s**（`--timeout` 默认 60000 ms）：按 ~60 个图元操作一批，超时前主动拆成 2–3 批。
6. **位号是"全工程唯一"，不是页内唯一**：第 2 页写 `setState_Designator('C101')` 而第 1 页已有 C101 时，系统会**静默改成 `C1`**（实测）。按页分段编号（第 1 页 `R101/C101`，第 2 页 `R201/C201`），改完用网表核对位号。
7. **两脚无源件有固定朝向**：0° 时 `pins['1']` 在左、`pins['2']` 在右。接反就把电容**串进信号通路**——网表里"都连上了"，实际直流断路。布线前先读引脚再决定 1/2 脚接哪边。
8. 位号不设置 → 网表无法核对 → 后面所有阶段都在猜。

