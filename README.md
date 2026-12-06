# jlc-hw — 嘉立创EDA 硬件全流程 Skills

把「想法 → 原理图 → PCB → 可制造 → 上电可用」整条链，固化成一组给 AI agent 用的 skill。

配套 [嘉立创EDA](https://lceda.cn/)（EasyEDA Pro；中文名「嘉立创EDA专业版」，英文名 **EasyEDA**，同一个产品）。

## 运行环境

| 项 | 值 |
|---|---|
| 客户端入口 | <https://lceda.cn/>（嘉立创EDA专业版） |
| 执行通道 | **CLI**：`lceda-pro`（国内）/ `easyeda-pro`（国际），配 [`easyeda-cli`](https://github.com/easyeda/easyeda-cli-skill)；**bridge**：`http://localhost:49620`，配 `easyeda-api`；**MCP**：`lceda-pro --mcp http --port <n>` |
| 坐标单位 | 原理图 `0.01 inch`（10 mil）／ PCB `1 mil` |

通道怎么选、各自坑在哪：见 [skills/jlc-hw/references/execution-channels.md](skills/jlc-hw/references/execution-channels.md)。

## 安装

```bash
# 1. 套件本体
npx skills add SeaHi-Mo/jlc-hw-skills -a codex -g -y

# 2. 执行通道（官方 CLI skill，必需）
npx skills add easyeda/easyeda-cli-skill -a codex -g -y

# 3. API 事实源（官方，本套件不重复 API 细节，必需）
npx skills add easyeda/easyeda-api-skill -a codex -g -y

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

| skill | 作用 | 必要性 |
|---|---|---|
| [`easyeda-cli`](https://github.com/easyeda/easyeda-cli-skill) | 执行通道：CLI 驱动桌面客户端（开工程、Source API、导出、会话） | **必需** |
| [`easyeda-api`](https://github.com/easyeda/easyeda-api-skill) | API / 文件格式 / bridge（编辑器内 JS、扩展调试） | **必需**（本套件不重复 API 事实） |
| `easyeda-schematic-drawing` | 原理图落图的已验证 API 与摆放规则 | 画图时需要 |

### 官方 skill 家族与重叠处理

`easyeda` 组织下还有：`easyeda-eprj3-skill`、`easyeda-format-skill`、`easyeda-enhanced-schematic-skill`、`easyeda-schematic-review-skill`、`spice-model-skill`、`extension-dev-skill`。

其中 **`easyeda-enhanced-schematic-skill` / `easyeda-schematic-review-skill` 与 `jlc-sch` / `jlc-review` 职能重叠**。两者都装时的分工：

- 官方 skill 管**怎么做**（API 用法、编辑器操作）；
- `jlc-*` 管**做到什么算对**（出口判据、验收、交接物）。

不要在两处维护同一份 API 说明。

## 结构

| skill | 环节 | 产出的交接物 |
|---|---|---|
| **`jlc-hw`** | 总入口：阶段导航、全局约定、交接协议 | —— |
| `jlc-lib` | 器件与库：选型、符号/封装校验、LCSC 号 | 器件表 |
| `jlc-sch` | 原理图：电源树、去耦、接口保护、跨页网络 | 网表 + 单端网络清单 |
| `jlc-review` | 原理图评审：设计正确性清单 | 问题表（含严重度） |
| `jlc-pcb` | 布局布线：板框、分区、电源、布线、测试点 | 已布通的 PCB |
| `jlc-drc` | 规则与制造可行性 | DRC 0 违规 + 风险清单 |
| `jlc-bom` | BOM、替代料、基础库优先 | 可下单 BOM |
| `jlc-fab` | 出 Gerber / 钻孔 / 贴片文件、拼板 | 下单文件包 |
| `jlc-bringup` | 首件与上电调试 | 调试记录 |

## 命名规则

- 套件名 `jlc-hw`，前缀统一 `jlc-`，全小写 kebab。
- 名词短词表领域（`jlc-lib`、`jlc-pcb`），动词在前表任务；一套里不混用。
- 不用 `-skill` / `-tool` / `-assistant` 这类无信息量后缀。

## 设计原则

1. **单一事实源**：API 名称、签名、坐标单位查 `easyeda-api`；CLI 命令查本机 `lceda-pro --help` 与 `lceda-pro doc`。本套件只说"该做什么、怎么判断做对了"，不复制 API 细节（复制必腐）。
2. **每阶段有硬验收**：过不了验收不进入下一阶段。验收必须是可观测的（网表、DRC 报告、截图、实测值），不是"看起来对"。
3. **不猜**：没有验证过的 API/参数写"待验证"，不写进流程；工艺参数（最小线宽等）查嘉立创当期工艺能力页，不背数字。
4. **改版优先重建**：版式大改时删页重建，比逐个挪图元可靠。

## License

MIT
