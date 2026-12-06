# jlc-hw — 嘉立创EDA 硬件全流程 Skills

**中文** | [English](README.EN.md)

把「想法 → 原理图 → PCB → 可制造 → 上电可用」整条链，固化成一组给 AI agent 用的 skill。

配套 [嘉立创EDA](https://lceda.cn/)（EasyEDA Pro；中文名「嘉立创EDA专业版」，英文名 **EasyEDA**，同一个产品）。

## 运行环境

| 项 | 值 |
|---|---|
| 客户端入口 | <https://lceda.cn/>（嘉立创EDA专业版） |
| 执行通道 | **CLI**：`lceda-pro`（国内）/ `easyeda-pro`（国际）；**bridge**：`http://localhost:49620`；**MCP**：`lceda-pro --mcp http --port <n>` —— 均为客户端自带，不依赖外部 skill |
| 坐标单位 | 原理图 `0.01 inch`（10 mil）／ PCB `1 mil` |

通道怎么选、各自坑在哪：见 [skills/jlc-hw/references/execution-channels.md](skills/jlc-hw/references/execution-channels.md)。

## 平台支持

| 项 | 说明 |
|---|---|
| 客户端 | 跨平台（Windows / macOS / Linux），可执行文件分别为 `lceda-pro.exe` / `lceda-pro` |
| **本套件的辅助脚本** | **仅 Windows**：`*.ps1`，需 PowerShell 5.1+（部分功能需 `pwsh` 7） |
| 业务脚本 | `skills/jlc-init/scripts/*.js` 是**跨平台**的（在编辑器里跑，与宿主 OS 无关） |
| macOS / Linux | 脚本不可用，请按各 SKILL.md 里的命令序列手动执行 `lceda-pro`；等价命令见 [cli-reference.md](skills/jlc-hw/references/cli-reference.md#平台与脚本) |

## 安装

```bash
# 全局安装：落到 ~/.agents/skills，DSH(DeepSeek Harness) 会自动发现
npx skills add SeaHi-Mo/jlc-hw-skills -a codex -g -y

# 项目内安装：落到 <repo>/.agents/skills
npx skills add SeaHi-Mo/jlc-hw-skills -a codex -y

# 先看看有什么
npx skills add SeaHi-Mo/jlc-hw-skills -l
```

不用 `npx skills` 也行——把整个仓库 clone 下来，软链或复制到 skill 扫描根即可：

```bash
git clone git@github.com:SeaHi-Mo/jlc-hw-skills.git
ln -s "$PWD/jlc-hw-skills/skills/"* ~/.dsh/skills/     # 或者复制
```

## 依赖

**不依赖任何外部 skill。** 只需要本机装好 **嘉立创EDA专业版桌面客户端**（v4.1.70+，推荐 v4.1.118+）——CLI、bridge、MCP 三种执行通道全部由客户端自带。

| 外部依赖 | 说明 |
|---|---|
| 桌面客户端 | CLI 需 v4.1.70+；Source API v4.1.83+；落盘等待 v4.1.106+；画布一致性 v4.1.118+ |
| 脚本运行环境 | PowerShell 5.1+（仅 `*.ps1` 外壳）；**`jlc-init/scripts/*.js` 不需要 Node**——它们在编辑器里跑 |

### 依赖自检与安装指引

脚本不会只说一句"not found"就退出，而是**先自检、再给安装/升级指引**：

| 脚本 | 自检什么 | 缺失时 |
|---|---|---|
| `*.ps1` 外壳 | PowerShell ≥ 5.1、`lceda-pro` 是否存在 | 打印 PowerShell 升级链接 / 客户端下载页（国内 `lceda.cn/page/download`、国际 `easyeda.com/page/download`） |
| `jlc-init/scripts/*.js` | 是否桌面客户端（`isClient()`）、编辑器版本是否 ≥ `4.1.83` | 抛错并附同样的下载/升级链接，`editorVersion` 会回带在结果里 |

之所以要自检：`.js` 的目标环境是**编辑器内部**，Node 用不上；真正会缺的是客户端本身或版本太旧（`Source API` 等能力有版本门槛）。

API 与文件格式的事实源是本机客户端的 `doc` 命令族（`lceda-pro doc api` / `doc format`），跟着客户端版本走，本套件不复制一份可能过期的 API 目录。


## 结构

| skill | 环节 | 产出的交接物 |
|---|---|---|
| **`jlc-hw`** | 总入口：阶段导航、全局约定、交接协议 | —— |
| `jlc-init` | 建工程：问名称 → 建工程 → 改名默认板/原理图/PCB；也用于给已有工程**新增板**（先问板名） | 空工程骨架 / 一块新板 |
| `jlc-ref` | 找参考电路：**先 CLI（扫库内复用模块/查规格书/读成数据）**，拿不到再走 web（datasheet、参考设计、开源工程），交叉验证 | **参考卡片**（来源 + 连接表 + 待验证） |
| `jlc-lib` | 器件与库：选型、符号/封装校验、LCSC 号 | 器件表 |
| `jlc-sch` | 原理图：电源树、去耦、接口保护、跨页网络 | 网表 + 单端网络清单 |
| `jlc-review` | 原理图评审：设计正确性清单 | 问题表（含严重度） |
| `jlc-pcb` | 布局布线：板框、分区、电源、布线、测试点 | 已布通的 PCB |
| `jlc-drc` | 规则与制造可行性 | DRC 0 违规 + 风险清单 |
| `jlc-bom` | BOM、替代料、基础库优先 | 可下单 BOM |
| `jlc-fab` | 出 Gerber / 钻孔 / 贴片文件、拼板 | 下单文件包 |
| `jlc-bringup` | 首件与上电调试 | 调试记录 |

## 参考资源（随 skill 一起分发）

| 文件 | 内容 |
|---|---|
| [skills/jlc-hw/references/cli-reference.md](skills/jlc-hw/references/cli-reference.md) | CLI 命令总表、响应信封、`invoke` 契约、四道等待屏障、坐标系与单位、版本差异 |
| [skills/jlc-hw/references/execution-channels.md](skills/jlc-hw/references/execution-channels.md) | CLI / bridge / MCP 三条通道怎么选 |
| [skills/jlc-hw/references/schematic-sheet.md](skills/jlc-hw/references/schematic-sheet.md) | 图纸元件 `Sheet-Symbol_A4` 校验、标题栏字段可写/只读、写入坑 |
| [skills/jlc-hw/scripts/detect-eda-cli.ps1](skills/jlc-hw/scripts/detect-eda-cli.ps1) | 只读探测：发行版、可执行文件、版本、端点连通性 |
| [skills/jlc-hw/scripts/launch-eda.ps1](skills/jlc-hw/scripts/launch-eda.ps1) | 幂等启动客户端：有会话就复用，没有就启动并轮询到可用 |
| [skills/jlc-init/scripts/create-project.js](skills/jlc-init/scripts/create-project.js) | 建工程 + 改默认板/原理图/PCB 命名（含兜底重建、回读重试、图纸校验、dryRun） |
| [skills/jlc-init/scripts/add-board.js](skills/jlc-init/scripts/add-board.js) | 同工程内加板并改名（同样的兜底与防护） |
| [skills/jlc-init/scripts/add-page.js](skills/jlc-init/scripts/add-page.js) | 同一原理图下新建图页并命名（重名检查、异步入树轮询、图纸校验、dryRun） |
| [skills/jlc-init/scripts/delete-page.js](skills/jlc-init/scripts/delete-page.js) | 删除单个图页：**强制 `confirmed:true`**（无确认直接拒绝）、最后一页保护、删后回读校验 |
| [skills/jlc-init/scripts/check-project.ps1](skills/jlc-init/scripts/check-project.ps1) | 工程体检：客户端可用性 + 17 项校验（命名/归属/板数/图纸四项/游离文档），exit 0 才算通过 |
| [skills/jlc-init/scripts/check-project.js](skills/jlc-init/scripts/check-project.js) | 上面那个体检的 invoke 层实现，也可直接 `--code-file` 调用 |
| [skills/jlc-init/scripts/launch-eda.ps1](skills/jlc-init/scripts/launch-eda.ps1) | `jlc-init` 自带的启动器副本（不跨 skill 引用） |
| [skills/jlc-sch/references/schematic-sheet.md](skills/jlc-sch/references/schematic-sheet.md) | `jlc-sch` 自带的图纸规范副本（不跨 skill 引用） |
| [skills/jlc-sch/scripts/check-card.ps1](skills/jlc-sch/scripts/check-card.ps1) | 参考卡片门禁：章节/来源/连接表出处/待验证，exit 0 才许开画 |

> **每个 skill 自包含**：脚本与 references 都在自己目录下，互不引用。用户只装 `jlc-sch` 时，它不会去读 `jlc-hw` 的文件。代价是少量重复——`launch-eda.ps1`、`schematic-sheet.md` 各有一份副本。

外部权威文档：官方 AI 版 CLI 文档 <https://prodocs.easyeda.com/storage/texts/api/guide/cli-for-ai.md>。
**冲突时以本机 `lceda-pro --help` 与 `lceda-pro doc` 为准**——官方文档也会滞后于客户端版本。

## 命名规则

- 套件名 `jlc-hw`，前缀统一 `jlc-`，全小写 kebab。
- 名词短词表领域（`jlc-lib`、`jlc-pcb`），动词在前表任务；一套里不混用。
- 不用 `-skill` / `-tool` / `-assistant` 这类无信息量后缀。

## 设计原则

1. **单一事实源**：API 名称、签名、坐标单位查本机 `lceda-pro doc api`，CLI 命令查 `--help`。本套件只说"该做什么、怎么判断做对了"，不复制 API 细节（复制必腐）。
2. **每阶段有硬验收**：过不了验收不进入下一阶段。验收必须是可观测的（网表、DRC 报告、截图、实测值），不是"看起来对"。
3. **不猜**：没有验证过的 API/参数写"待验证"，不写进流程；工艺参数（最小线宽等）查嘉立创当期工艺能力页，不背数字。
4. **改版优先重建**：版式大改时删页重建，比逐个挪图元可靠。
5. **确认一律用提问工具**：需要用户拍板的事（工程名、删改、选料）都用 `ask_user_question` 在同一轮问清，不用文字提问把流程拖成两轮，也不替用户做决定。

## License

MIT
