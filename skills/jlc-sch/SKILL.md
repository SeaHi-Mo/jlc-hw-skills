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

## 分工（重要）

| 关注点 | 去哪 |
|---|---|
| 电路设计对不对（电源、去耦、保护、配置） | **本 skill** |
| 怎么把图落到画布上（API、坐标、摆放规则、文字不压盖） | 本 skill 下方「落图」+ 本机 `lceda-pro doc api` |
| API 签名、单位、执行环境限制 | 本机 `lceda-pro doc api --search <关键词>` |

先想清楚"要画什么"，再调 API。**先画后想**的返工成本是重画整页。

## 第 0 步：门禁 —— 先有合格的参考卡片

**没有卡片，不开画。** 每块功能电路（电源、主控、接口保护…）都应当有 `jlc-ref` 产的参考卡片，且能过体检。

```powershell
pwsh -NoProfile -File <本 skill 目录>/scripts/check-card.ps1 -Path <卡片.md>
# 机器可读：-Json
```

体检 6 项，exit 0 才算过：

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

## 落图（8 步，API 事实以本机 `doc` 为准）

下面是验证过的一套骨架；换客户端版本后先用 `lceda-pro doc api --search <关键词>` 核对方法名再跑。

1. **建页**：`dmt_Schematic.createSchematicPage(schUuid)` → `modifySchematicPageName(pageUuid,'名字')` → `openDocument(pageUuid)`
2. **放件**：`lib_Device.search(mpn)` 取 `{libraryUuid, uuid}` → `sch_PrimitiveComponent.create(dev, x, y, undefined, rot, false, true, true)`
3. **读引脚**：`getAllPinsByPrimitiveId(id)` —— 这一步产出后面所有坐标，**绝不假设符号尺寸**
4. **写线**：`sch_PrimitiveWire.create([x1,y1,x2,y2,…])`，中间节点**不传 net**
5. **标签/符号**：`sch_PrimitiveAttribute.createNetLabel(x,y,net)`、`sch_PrimitiveComponent.createNetFlag('AnalogGround'|'Power', net, x, y, rot)`
6. **位号**：`c.toAsync().setState_Designator('R101'); await done()`
7. **标题栏**：`modifySchematicPageTitleBlock(true, { Drawed:{value:'…'}, Version:{value:'V1.0'} })`（作用于当前打开页）
8. **验收**：网表 + 导出 PNG 目检（见下）

两条最容易忘：

- 位号默认是 `R?`/`C?`，必须 `setState_Designator` 显式设置，否则十个元件十个 `R?`。
- 电源/地符号 rotation：`0` 朝下 / `90` 朝左 / `180` 朝上，放反会压到相邻引脚上。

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

**A. 网表**

```js
const netlist = await eda.sch_Netlist.getNetlist('Protel2');
```

- 关键引脚逐个核对：该接的接上、该隔离的隔离。
- 列出**所有单端网络**（只有一个端点）与悬空引脚，逐个判读：`故意 NC` / `漏连`。判读结论要写下来，不能"看着像没问题"。

**B. 电源域闭环**：每个电源域从源头到负载能连续走通，没有开路、没有跨域串接。

**C. 目视**：`sch_ManufactureData.getPngFile('x',{width:4096})` 导出（多图页返回整本 zip），逐页看。程序说通了不算通。

## 坑

1. **`createNetLabel` 会自动延伸 20–30 单位引线**，落点附近有别的网络就直接短路。标签放引出线末端并留空。
2. **导线穿过引脚 = 与该引脚短接**。竖放的地电容尤其危险。
3. **相邻网络两条线相交 = 合并成一个网络**。跨线必须绕行，换通道。
4. **大改版式别挪图元，删页重建**（`deleteSchematicPage` + `createSchematicPage`）。
5. `/execute` 默认 30s 超时：一次调用控制在 ~60 个图元操作以内，拆 2–3 次。
6. 位号不设置 → 网表无法核对 → 后面所有阶段都在猜。

