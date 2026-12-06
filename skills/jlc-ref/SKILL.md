---
name: jlc-ref
description: >-
  画原理图前找参考电路：先查库内复用模块（CLI），没有再查 web；交叉验证后出参考卡片。EN: reference design, schematic reference, open source, jlc-ref
---

# jlc-ref · 找参考原理图

## 何时用

- 拿到功能需求，要动手画原理图之前（顺序上在**建工程之后、画图之前**）
- 遇到没用过的芯片/模组，要确认"应用电路到底怎么接"
- 评审时怀疑某处接法，需要找权威依据

**不做**：器件选型（`jlc-lib`）、画图（`jlc-sch`）。

## 核心策略：**CLI 优先，web 兜底**

```
需求 → 阶段 A：查库内复用模块（CLI，秒级）
         ├─ 命中且参数够用 → 直接进卡片
         └─ 没命中 / 参数不够 → 阶段 B：查 web（datasheet、原厂参考设计、开源工程）
```

**先 CLI 不是偏好，是因为它快且同生态**：`lib_Cbb` 返回的模块自带功能、关键参数、接口网名、封装、应用要点，还能一键落图截图（见阶段 A 第 3 步）。

## 阶段 A：库内检索（CLI）

### A1. 扫（**不知道模块名**时，按功能扫）

这是最常见的情形：你只知道"要 12V 降到 5V、2A"，不知道库里有哪个模块能用。

```powershell
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/scan-cbb.js `
  --args '{"need":"12V 输入降到 5V，2A 输出"}' --timeout 120000
```

- `need` 用自然语言写，电压/电流/功能词随便写（支持 `12V→5V`、`降到`、`500mA`、英文 `buck` 等）
- 返回 `parsed`（解析出的 vin / vout / iout / 功能）+ `hits`（按匹配度排序，每条带 `reasons`）
- 其它参数：`keywords` 直接指定搜索词数组、`perKeyword` 每词取多少条、`browse:true` 全库扫

实测（`need = "12V 输入降到 5V，2A 输出"`）：

| 模块 | 分数 | 理由 |
|---|---|---|
| `LMR33630ADDAR` | 11 | 输入 12V 在 3.8–36V；**默认输出正好 5V**（无需改分压） |
| `MP1476GTF-Z` | 11 | 输入 12V 在 4.2–18V；默认输出正好 5V |
| `EA8212T6R` | 9 | 输入 12V 在 4.5–18V；未确认能输出 5V |
| `TMI3113B` | 1 | 输入 12V **超范围**（2.7–5.5V），扣分 |

打分是启发式（输入范围 / 输出能力 / 额定电流 / 功能词），**`reasons` 要自己读**，别只看分数。

### A1b. 精确查（**已知型号 / 关键字 / LCSC**）

```powershell
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/find-ref.js `
  --args '{"keyword":"降压","limit":5}' --timeout 90000
```

| 目的 | args |
|---|---|
| 复用模块 + 器件一起搜 | `{"keyword":"降压"}` |
| 只搜复用模块 | `{"keyword":"MP1476","kind":"cbb"}` |
| 只搜器件（符号/封装/3D/LCSC） | `{"keyword":"MP1476","kind":"device"}` |
| 按 C 编号精确定位器件 | `{"lcsc":["C316459","C1525"]}` |
| 看某模块详情（含 `boards[0].schematic`） | `{"cbbUuid":"<uuid>","libraryUuid":"<lib>"}` |

器件结果里带 **`datasheet` 链接**（立创商城的 PDF 查看页），实测 `ME6211C33` 的四个变体各有独立链接：

```
ME6211C33M5G     C42754311  SOT-23-5  → https://item.szlcsc.com/datasheet/ME6211C33M5G/44847672.html
ME6211C33M5G-N   C82942     SOT-23-5  → https://item.szlcsc.com/datasheet/ME6211C33M5G-N/84106.html
ME6211C33R5G     C235316    SOT-353   → https://item.szlcsc.com/datasheet/ME6211C33R5G/235033.html
ME6211C33U4AG-N  C428904    FBP4L     → https://item.szlcsc.com/datasheet/ME6211C33U4AG-N/424054.html
```

⚠️ 两个限制：

1. **链接可能为空**（实测 `ME6211-18` 的 `Datasheet` 就是空串）——空就走 web 搜 `型号 datasheet pdf`。
2. **链接是查看页，不是 PDF 正文**：抓这个 HTML 只能拿到标题（页面靠 JS 渲染）。它适合当**出处凭证**写进卡片；要读参数，用结果里的 `description`（已含输出电压/电流/PSRR 等）或去厂商官网找 PDF。

同一器件不同**封装**的 datasheet 链接不同（上面 M5G 与 R5G 就不同），选型时按封装对号入座。

返回里的 `description` 就是一份结构化参考设计：

```
功能｜1.0MHz 同步降压 DC-DC，输出 3A，输入 2.7-5.5V…
关键参数｜输入 2.7-5.5V；基准 0.6V；软启动 0.8ms；UVLO 2.5V；热关断 155°C…
接口｜VCC_IN（输入电源）、VCC_OUT（输出电源）、GND（电源地）
供电｜单电源 2.7-5.5V，输出默认 1.2V/3A
封装｜SOT23-5
应用要点｜Vout=0.6×(1+R1/R2)；轻载 PFM；短路时 FB<300mV 触发降频限流
```


### A2. 读成数据（**agent 用这个**，不是看图）

```powershell
# 把模块放进当前（一次性）工程第一页，然后读成结构化数据
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/read-cbb.js `
  --args '{"keyword":"降压"}' --timeout 180000

# 只要模块自带的文字描述，不落图
--args '{"keyword":"降压","descriptionOnly":true}'

# 已放置过：只解析当前页（只读）
--args '{"parseOnly":true}'
```

返回的四块数据：

| 字段 | 内容 |
|---|---|
| `description` | 模块自带的「功能 / 关键参数 / 接口 / 供电 / 封装 / 应用要点」 |
| `components[]` | 位号、型号、封装、**LCSC**、厂家、`datasheet` URL、BOM 分类（Basic/Extended） |
| `nets[]` | 每个网络名 + 挂在上面的引脚（`位号-脚号 型号-引脚名`） |
| `raw` | 原始 Protel2 片段（调试用，截断 1200 字符） |

实测样例（TMI3113B 模块）：

```
components: U1 TMI3113B SOT-23-5 C2889165 TMI(拓尔微) Datasheet=https://…/TMI3113B/3110169.html
            C1 22uF C1206 C22367834  R1/R2 68kΩ R0603 C23231(基础库)  L1 FXL0530-2R2-M C177247
nets:       VCC_IN → U1-1(EN) U1-4(IN) C1-2 H1-1
            GND    → U1-2 C1-1 R2-1 H2-2 H1-2
            $1N4   → U1-3(LX) L1-1
            $1N6   → U1-5(FB) R1-1 R2-2 C2-1
            VCC_OUT→ L1-2 R1-2 C2-2 H2-1
```

**这已经足够填参考卡片的「连接表」和「器件表」**，不需要任何图片。

> 数据来源：`lib_Cbb.search/get` + `sch_Netlist.getNetlist('Protel2')`。
> 注意 `Protel2` 是分组文本；`JLCEDA` 格式返回 JSON，但连接关系在 `components[].pins` 里，字段集合不同，不能混着解析。

### A3. 看图（**只为人核对**，不是给 agent 读的）

```powershell
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/preview-cbb.js `
  --args '{"keyword":"降压","out":"<绝对路径>/ref-preview.png"}' --timeout 180000
```

链路（实测）：`lib_Cbb.get` → `boards[0].schematic` 当图页引用 → `placeCbbSchematicPage` → `zoomToAllPrimitives` → `getCurrentRenderedAreaImage` → `saveFileToFileSystem`。

只在需要**人工目检**时用；agent 的判断依据应当来自 A2 的数据。

### A4. 库内覆盖是**窄**的（实测）

| 需求 | 库内命中 |
|---|---|
| 降压 / MOS | ✅ |
| LDO / 晶振 / RS485 / 电平转换 | ❌ |
| 升压（5V→12V 1A）/ 锂电池充电 1A | ❌（按功能扫无候选） |

**结论：命中是意外之喜，落空是常态。** 库内没有就直接进阶段 B，不要为找库内模块反复换词。

## 阶段 B：web 检索（T1–T4）

| 步 | 查什么 | 怎么查 |
|---|---|---|
| 1 | 芯片 datasheet | 型号 + `datasheet pdf`；厂商官网优先，其次立创商城器件页 |
| 2 | 应用笔记 / 参考设计 | 型号 + `reference design` / `typical application` / `app note` / `hardware design guidelines` |
| 3 | 官方 EVB / 模组手册 | 模组型号 + `原理图` / `schematic`；模组手册的应用电路章节 |
| 4 | 开源平台 | 立创开源硬件平台 [oshwhub.com](https://oshwhub.com/explore)；GitHub 搜 `型号 + schematic` / `kicad` |
| 5 | 社区 | 论坛、博客 —— **只用来找线索或排错经验** |

站点清单、各自擅长与坑、查询词模板：`references/source-catalog.md`。

## 什么时候必须退到 web（不看阶段 A 结果也要查）

- 需要**引脚编号**和**时序**（库内只给网名与参数概览）
- 需要**整板方案**（库内只到芯片级参考电路）
- 库内描述里出现"典型/参考"字样但**没给具体阻容值**
- 器件是**新料/冷门料**，库内没有或描述过简
- 要做**跨来源交叉验证**（只靠库内等于只有一个来源）

## 六条铁律

1. **原厂优先**：datasheet > 原厂 EVB/参考设计 > 开源工程 > 社区。库内复用模块等同"厂商/平台整理稿"，可作线索与参数来源，但**引脚与时序仍要回 datasheet**。
2. **至少两个独立来源**一致。互相转载的两篇算一个来源。
3. **冲突时按来源等级裁决**：datasheet > 参考设计 > 库内模块 > 开源工程 > 社区。
4. **每个电阻电容值都要能说出出处或计算依据**（"别人这么画"不算依据）。
5. **抄连接关系，不抄图纸**：网表级"谁连谁"可以学；工程文件、图片、布局不能直接拿来当自己的（见「许可」）。
6. **不确认就不画**：卡片里必须有一行"待验证"，写清哪几条还没在 datasheet 上核实。

## 交叉验证清单

- [ ] 引脚号 + 封装与本项目要用的**完全一致**（同型号不同封装，引脚常不同）
- [ ] 供电范围覆盖本项目电压（3.3V 参考设计不能直接套 5V 系统）
- [ ] 每个外围器件都标了值，且能指到出处（库内描述 / datasheet 页码 / 参考设计编号）
- [ ] 有**独立的第二个来源**印证核心连接
- [ ] 参考资料的**年份/版本**晚于芯片重要改版
- [ ] 记录 URL 或模块 uuid、访问日期、许可证

## 要抄什么，不要抄什么

| 抄（可作依据） | 不抄（或只作参考） |
|---|---|
| 引脚连接、上拉/下拉、NC 处理 | 布局、走线、丝印风格 |
| 供电域、去耦数量与容值、储能电容 | 与本项目无关的附加功能 |
| 时钟方案（频点、负载电容、串阻） | 不同封装/温区的引脚映射 |
| 复位、BOOT/使能、启动配置脚电平 | 开源工程的"省略版"（常省去耦和保护） |
| 接口保护（ESD、限流、共模） | 只给图不给型号的"参考图" |
| 关键时序（上电顺序、使能延迟） | 没有出处的"经验值" |

## 交付物：参考卡片

每模块一张，模板见 `references/card-template.md`。必填：

| 字段 | 内容 |
|---|---|
| 模块 / 目标功能 | 例如"5V→3.3V 降压，1A" |
| 主器件 | 型号 + 封装 + LCSC 号（交给 `jlc-lib`） |
| 来源 | ≥2 条，标**层**（T0 库内 / T1 datasheet / T2 EVB / T3 开源 / T4 社区）+ 出处 + 日期 + 许可 |
| 连接表 | 网络 → 器件 → 引脚 → 参数（每条有出处） |
| 与本项目的差异 | 改了什么、为什么 |
| 未采纳方案 | 看过但不用的，写理由 |
| 待验证 | 还没核实的点 + 验证方法 |

卡片是**阶段交接物**：交给 `jlc-lib`（器件清单、LCSC）与 `jlc-sch`（连接关系、命名）。

## 许可与合规

| 情况 | 做法 |
|---|---|
| 库内复用模块 | 可直接放置使用（同一生态）；但别把整个模块当自己的设计发布 |
| datasheet / 原厂参考设计 | 可用于设计参考，遵守厂商免责声明；不要整篇转载 |
| 开源工程（GPL / CERN-OHL-S 等传染性许可） | **不要复制工程文件**到闭源项目；学连接关系可以 |
| CC-BY / CC-BY-SA | 可用，需署名；SA 有传染性 |
| 没标许可的工程 | 默认"保留所有权利"，只当阅读参考 |
| 任何情况 | 不把别人的工程改名当自己的作品发布 |

## 交接

```
jlc-ref（参考卡片） ──→ jlc-lib（器件清单、LCSC 号）
                    └─→ jlc-sch（连接关系、命名、去耦/保护位置）
```

## 坑

1. **库内 CBB 命名是 `C<LCSC号>-<型号>`**，别把整串当型号去搜 datasheet；`find-ref.js` 已拆出 `lcsc` / `mpn`。
2. **`lib_Cbb.search` 冷启动会抛 `DOCUMENT_NOT_READY`**（库列表还在初始化）——脚本自动重试，自己写的话要处理。
3. **库内只到芯片级**：整板方案、天线净空、连接器选型还是要 web。
4. **datasheet 版本不对**：同型号改版后引脚复用/默认电平会变，先看文档日期与 Errata。
5. **参考设计是另一个封装**：QFN 与 LQFP 电源脚分布常不同，照抄会连错。
6. **两个"来源"其实同源**：A 站转载 B 站，标成两个来源等于没验证。
7. **拿 AI 生成的电路当参考**：模型会编出"看起来合理"的接法，必须回 datasheet 核实。
8. **落图脚本是写操作**：`preview-cbb.js` 会往当前工程第一页放电路，只在一次性工程里跑。
