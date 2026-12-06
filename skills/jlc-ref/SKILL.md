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

## 前置：先拿到一个会话

本 skill 的脚本都要通过 `lceda-pro invoke --session <id>` 跑。`<id>` 这么来：

```powershell
lceda-pro session list | Out-String          # 找 status=alive 的那条
```

没有 alive 会话就启动一个（本 skill 不自带启动器，用 `jlc-hw` 的；没装就用下面的原生命令）：

```powershell
lceda-pro open | Out-String                  # 开一个编辑器，返回 sessionId
```

⚠️ 三个环境事实：

- **必须用 pwsh 7** 传 `--args`；Windows PowerShell 5.1 会吞 JSON 引号（`INVALID_ARGS`）。
- CLI 的 stdout 用 `$x = & lceda-pro …` **抓不到**，必须 `| Out-String`。
- `session close` 后会话仍会以 `status:closed` 留在列表里，不代表没关成功。

## 核心策略：**CLI 走完 A1–A5，web 才是兜底**

```
需求
 ├─ A1 scan-cbb        按功能扫库内复用模块（不知道型号时）
 ├─ A2 find-datasheet  按型号查规格书（库内 datasheet 链接 + 电气参数）
 ├─ A3 find-ref        精确查模块/器件（补充）
 ├─ A4 read-cbb        读成数据（连接表，agent 的判断依据）
 ├─ A5 preview-cbb     出图（只给人看）
 └─ 以上都拿不到 ────→ B：web（datasheet PDF、原厂参考设计、开源工程）
```

**先 CLI 不是偏好**：库内返回的是结构化数据（参数、网表、LCSC、datasheet 链接），秒级、无需联网检索；web 是最后一步，不是第一步。

## 阶段 A：库内检索（CLI）—— 先走完这一整段

按 **A1 → A2 → A3** 的顺序走，每一步都可能直接结束研究；都不行才进阶段 B。

### A1. 按功能扫（**不知道模块名**时）

```powershell
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/scan-cbb.js `
  --args '{"need":"12V 输入降到 5V，2A 输出"}' --timeout 120000
```

- `need` 自然语言写，电压/电流/功能词随便写（`12V→5V`、`降到`、`500mA`、`buck` 都识别）
- 返回 `parsed`（vin / vout / iout / 功能）+ `hits`（按匹配度排序，每条带 `reasons`）
- **`parsed.iout` 单位已归一为 A**（`500mA → 0.5`；`2A → 2`）
- 其它参数：`limit`（默认 8；每条带 1–1.5KB description，只要理由就给 2–3）、`keywords` 直接指定搜索词、`perKeyword`、`browse:true` 扫全库

实测（`12V 输入降到 5V，2A 输出`）：

| 模块 | 分数 | 理由 |
|---|---|---|
| `LMR33630ADDAR` | 11 | 输入 12V 在 3.8–36V；**默认输出正好 5V** |
| `MP1476GTF-Z` | 11 | 输入 12V 在 4.2–18V；默认输出正好 5V |
| `EA8212T6R` | 9 | 输入 12V 在 4.5–18V；未确认能输出 5V |
| `TMI3113B` | 1 | 输入 12V **超范围**（2.7–5.5V），扣分 |

打分是启发式，**`reasons` 要自己读**，别只看分数。

### A2. 按型号查规格书（**排在 scan-cbb 之后**）

```powershell
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/find-datasheet.js `
  --args '{"mpn":"ME6211C33"}' --timeout 90000
# 已知立创编号：--args '{"lcsc":"C82942"}'
```

返回每个变体的 **`datasheet` / `productUrl`** + 从 `description` 拆出的 `params`；
`variants` 按**封装族**归组（`SOT-23-5_…-BR` 与 `…-BL` 同族）。

实测 `ME6211C33`（四个变体，各有独立规格书）：

| 型号 | LCSC | 封装 | datasheet |
|---|---|---|---|
| ME6211C33M5G | C42754311 | SOT-23-5 | `…/ME6211C33M5G/44847672.html` |
| ME6211C33M5G-N | C82942 | SOT-23-5 | `…/ME6211C33M5G-N/84106.html` |
| ME6211C33R5G | C235316 | SOT-353 | `…/ME6211C33R5G/235033.html` |
| ME6211C33U4AG-N | C428904 | FBP4L | `…/ME6211C33U4AG-N/424054.html` |

参数（这三个变体一致；注意 `ME6211C33M5G` 那条 `description` 为空 → `params:{}`）：`工作电压 6V / 输出电压 3.3V / 输出电流 500mA / PSRR 70dB@1kHz / 固定输出`。

⚠️ 三条限制：

1. **链接可能为空**（实测 `ME6211-18` 就没有）→ `needsWeb:true`，转阶段 B。
2. **链接是查看页，不是 PDF 正文**：抓 HTML 只拿到标题（JS 渲染）。它的用处是**出处凭证**；参数用 `params`，引脚/时序去厂商 PDF。
3. **同型号不同封装 = 不同规格书**，别拿 SOT-23 的手册画 SOT-353 的封装。

#### 多封装必须 ask（硬门禁）

返回里有 `needChoosePackage`（= `variants.length > 1`）与 `packageChoices`。**为 true 时不许自己挑一个继续**，必须用 ask 工具让用户选：

- 每个选项写成：`<封装> · <对应型号> · <LCSC>`，让用户一眼看到差异
- 说明后果：**不同封装 → 不同 LCSC → 不同规格书 → PCB 焊盘不同**，选错要重画
- 用户选定后，用该封装的 `lcsc` 继续（后续 `find-ref`、`jlc-lib`、卡片都用这个编号）

实测 `ME6211C33` 就是三种封装（SOT-23-5 / SOT-353 / FBP4L），必须问。用户没回答就再问一次，不许默认取第一条。

### A3. 精确查模块 / 器件（补充查询）

```powershell
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/find-ref.js `
  --args '{"keyword":"降压","limit":5}' --timeout 90000
```

| 目的 | args |
|---|---|
| 复用模块 + 器件一起搜 | `{"keyword":"降压"}` |
| 只搜复用模块 | `{"keyword":"MP1476","kind":"cbb"}` |
| 只搜器件（符号/封装/3D/LCSC/datasheet） | `{"keyword":"MP1476","kind":"device"}` |
| 按 C 编号精确定位器件 | `{"lcsc":["C316459","C1525"]}` |
| 看某模块详情（含 `boards[0].schematic`） | `{"cbbUuid":"<uuid>","libraryUuid":"<lib>"}` |

模块的 `description` 本身就是一份结构化参考设计：

```
功能｜1.0MHz 同步降压 DC-DC，输出 3A，输入 2.7-5.5V…
关键参数｜输入 2.7-5.5V；基准 0.6V；软启动 0.8ms；UVLO 2.5V；热关断 155°C…
接口｜VCC_IN（输入电源）、VCC_OUT（输出电源）、GND（电源地）
供电｜单电源 2.7-5.5V，输出默认 1.2V/3A
封装｜SOT23-5
应用要点｜Vout=0.6×(1+R1/R2)；轻载 PFM；短路时 FB<300mV 触发降频限流
```

### A4. 读成数据（**agent 用这个**，不是看图）

> ⚠️ **这是写操作，且不会替你建工程**：脚本把模块电路放进**当前已打开的工程**第一页再读网表。
> - 没有打开的工程时：用 `descriptionOnly` 只拿模块描述（不落图、不需要工程）；
> - **不要为了读数据去新建工程**——需要网表就请用户先开工程，或落到他自己指定的工程里；
> - 同一页重复跑会叠电路 —— 脚本已做幂等护栏（发现页内已有同名 `Reuse Block` 就跳过放置）；
> - 想只解析现有页面的用 `parseOnly`。

```powershell
# 用 scan-cbb 命中的那颗（强烈建议带 lcsc 锁定，否则默认取搜索第一条，可能是低分料）
lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/read-cbb.js `
  --args '{"keyword":"降压","lcsc":"C841384"}' --timeout 180000

# 也可以直接给模块 uuid（scan/find-ref 返回里的 uuid）
--args '{"cbbUuid":"68d7…","libraryUuid":"0819…"}'
```

| 字段 | 内容 |
|---|---|
| `cbb` | 模块名 / uuid / 自带 description |
| `components[]` | 位号、型号、封装、**LCSC**、厂家、`datasheet` URL、BOM 分类 |
| `nets[]` | 网络名 + 引脚（三段：`位号-脚号 型号-引脚名 电气类型`，如 `U1-1 TMI3113B-EN Passive`） |
| `placed` / `reusedExisting` / `write` | 是否真落了图、是否因已存在而跳过、是否写操作 |

实测样例（TMI3113B）：8 个器件、5 个网络，`VCC_IN → U1-1(EN) U1-4(IN) C1-2 H1-1` 这种精度，
**足够填参考卡片的「连接表」和「器件表」，不需要任何图片**。

其它模式：`{"descriptionOnly":true}` 只要文字不落图；`{"noPlace":true}` 不落图只回模块信息；`{"parseOnly":true}` 只解析当前页。

### A5. 看图（**只在用户明确要看时**，且不新建工程）

> **默认不预览。** 找模块、读数据都不需要图；`read-cbb` 的数据已经够填卡片。
> **绝不为了预览去新建工程**——这条没有例外。

只有当用户明确说"我想看看这张图长什么样"，才走这条路：

1. 先跑干跑，确认命中的模块与目标页（不写任何东西）：
   ```powershell
   --args '{"keyword":"降压","lcsc":"C841384","dryRun":true}'
   ```
2. 用户同意后，**落到他当前已打开的工程**的第一页并截图：
   ```powershell
   lceda-pro invoke --session <id> --code-file <本 skill 目录>/scripts/preview-cbb.js `
     --args '{"keyword":"降压","lcsc":"C841384","out":"<绝对路径>/ref-preview.png","confirmWrite":true}' `
     --timeout 180000
   ```

脚本的硬约束（不是建议）：**不创建工程、不切换工程**；没有打开的工程就直接报错；`confirmWrite` 不为 `true` 时只返回解析结果、不动工程——此时返回 `value.ok:false` + `value.needConfirm:true`（注意 `invoke` 外层仍是 `ok:true`，要看 `value.ok`）。

落图链路（实测）：`lib_Cbb.get` → `boards[0].schematic` 当图页引用 → `placeCbbSchematicPage`
→ `zoomToAllPrimitives` → `getCurrentRenderedAreaImage` → `saveFileToFileSystem`。

### A6. 库内覆盖是**窄**的（实测）

全库（`browse:true`）目前只有 **5 个**复用模块，**全是降压 DC-DC**：
`TMI3113B` / `LMR33630ADDAR` / `EA8212T6R` / `AP62250Z6-7` / `MP1476GTF-Z`。

| 需求 | 库内命中 |
|---|---|
| 降压 DC-DC | ✅ 仅此一类 |
| MOS / 负载开关 | ❌（搜"MOS"的命中来自描述里的 "MOSFET" 字样，是假阳性，且分数全负） |
| LDO / 晶振 / RS485 / 电平转换 | ❌ |
| 升压（5V→12V 1A）/ 锂电池充电 1A | ❌（按功能扫无候选） |

**命中是意外之喜，落空是常态**——落空就直接进阶段 B，别为找库内模块反复换词。
`scan-cbb` 在"命中全是负分"时也会给 `note` 提示转 web，别只看 `hits` 非空就以为找到了。

## 阶段 B：web 检索（T1–T4）—— **最后兜底**

只有阶段 A 拿不到（无候选、无 datasheet、参数不全、需要引脚/时序或整板方案）才走这里。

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

## 七条铁律

1. **原厂优先**：datasheet > 原厂 EVB/参考设计 > 开源工程 > 社区。库内复用模块等同"厂商/平台整理稿"，可作线索与参数来源，但**引脚与时序仍要回 datasheet**。
2. **至少两个独立来源**一致。互相转载的两篇算一个来源。
3. **冲突时按来源等级裁决**：datasheet > 参考设计 > 库内模块 > 开源工程 > 社区。
4. **每个电阻电容值都要能说出出处或计算依据**（"别人这么画"不算依据）。
5. **抄连接关系，不抄图纸**：网表级"谁连谁"可以学；工程文件、图片、布局不能直接拿来当自己的（见「许可」）。
6. **不确认就不画**：卡片里必须有一行"待验证"，写清哪几条还没在 datasheet 上核实。
7. **多封装必问用户**：同型号有多个封装时，用 ask 让用户选，不许自己挑——封装决定 LCSC、规格书和 PCB 焊盘。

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

卡片是**下一个 skill 的门禁**：`jlc-sch` 开画前会体检这张卡片，以下任一不满足就**不许开画**：

- 8 个章节齐全（照 `references/card-template.md`）
- 来源 ≥2 条，且至少一条不是 T4（社区只作线索）
- 连接表每行都有「出处」，不许留 `<待补>` 占位符
- 主器件表非空
- 「待验证」已清（或有用户书面接受）

所以产出卡片时按模板**填满**，别留占位符——留了会在下一环节被打回来。

## 坑

1. **库内 CBB 命名是 `C<LCSC号>-<型号>`**，别把整串当型号去搜 datasheet；`find-ref.js` 已拆出 `lcsc` / `mpn`。
2. **`lib_Cbb.search` 冷启动会抛 `DOCUMENT_NOT_READY`**（库列表还在初始化）——脚本自动重试，自己写的话要处理。
3. **库内只到芯片级**：整板方案、天线净空、连接器选型还是要 web。
4. **datasheet 版本不对**：同型号改版后引脚复用/默认电平会变，先看文档日期与 Errata。
5. **参考设计是另一个封装**：QFN 与 LQFP 电源脚分布常不同，照抄会连错。
6. **两个"来源"其实同源**：A 站转载 B 站，标成两个来源等于没验证。
7. **拿 AI 生成的电路当参考**：模型会编出"看起来合理"的接法，必须回 datasheet 核实。
8. **落图脚本都会写工程**：`read-cbb.js`（A4，读网表前要先落图）和 `preview-cbb.js`（A5）都往**当前工程**第一页放电路。两者**都不创建、不切换工程**；没有工程就用 `descriptionOnly` 拿描述，**别为了读数据或预览去新建工程**。
9. **器件库里混着用户自建料**：会有 `C9900015251`（无 datasheet）、名字就叫"MP1471降压芯片"、或 `TPS54302DDCR_C316459` 这种带 `_C` 后缀的条目。按名字当型号去搜 datasheet 会搜空——先看 `lcsc` 与 `manufacturer` 是否可信。
10. **`session close` 之后会话仍以 `status:closed` 留在列表里**（只是不再 alive），别以为没关成功又开一个。
11. **`limit` 直接决定上下文占用**：`scan-cbb` 默认 8 条、每条带 1–1.5KB description，一次约 12KB；只要看理由就给 `limit 2–3`。
