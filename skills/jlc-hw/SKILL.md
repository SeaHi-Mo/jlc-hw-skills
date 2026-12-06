---
name: jlc-hw
description: >-
  嘉立创EDA 硬件开发全流程入口：阶段导航、出口判据、交接协议。EN: jlc-hw, hardware flow, PCB, DRC, BOM, fab
---

# jlc-hw · 硬件全流程总入口

## 何时用

- 要在一块空项目上把设计做到能下单、能上电
- 任务横跨多个环节（例如"把这块板的电源改到 5V/3A 并重新出 Gerber"）
- 不确定当前该干什么，或不确定某步算不算做完

## 运行环境

- **客户端**：[嘉立创EDA](https://lceda.cn/)（EasyEDA Pro；中文「嘉立创EDA专业版」，英文 **EasyEDA**，是同一个产品）。调用任何 API 前先确认它开着、且已连上。
- **执行通道**（详见 `references/execution-channels.md`）：

  | 通道 | 入口 | 首选场景 |
  |---|---|---|
  | CLI | `lceda-pro`（国内）/ `easyeda-pro`（国际），客户端自带 | 脚本化：开工程、导出网表/BOM/Gerber/STEP/截图 |
  | bridge | `http://localhost:49620`，客户端自带 | 编辑器内 JS、扩展调试 |
  | MCP | `lceda-pro --mcp http --port <n>` | 反复调用、不想每次起进程 |

  探测脚本：`scripts/detect-eda-cli.ps1 -Text`（本套件自带，只读）。
  ⚠️ 本套件的 `*.ps1` **仅限 Windows（PowerShell 5.1+）**；macOS/Linux 请按 `references/cli-reference.md#平台与脚本` 里的命令序列手动执行。`jlc-init/scripts/*.js` 与宿主 OS 无关。
  启动客户端：`scripts/launch-eda.ps1 -Text`（幂等：有 alive 会话就复用，没有就启动并轮询到可用；`-Mode headless` 开隐藏窗口）。
  ⚠️ `doctor.connected=true` ≠ 有可用会话——窗口关掉后会话是 `status:closed`，判定看 `session list`。

  命令总表、响应信封、四道等待屏障、坐标系约定：`references/cli-reference.md`。
  API 与格式事实：本机 `lceda-pro doc api` / `doc format`（并附官方文档地址）。

- **单位**：原理图 `0.01 inch`（10 mil）；PCB `1 mil`。两套单位混用是"图放歪了"的头号原因。
- **PowerShell 陷阱**：`lceda-pro` 的 stdout 用 `$x = & …` 或 `> file` **抓不到**，必须 `| Out-String`。见 references。


## 自带脚本索引

本套件的动作都已固化，**不要自己现写 JS 或拼命令**——脚本里封装了改名回读重试、兜底重建、工程切换安全闸、异步轮询这些实测坑。

| 脚本 | 平台 | 作用 | 在哪用 |
|---|---|---|---|
| `jlc-hw/scripts/detect-eda-cli.ps1` | Windows | 只读探测：发行版、可执行文件、版本、端点连通性 | 首次接触 / 排障 |
| `jlc-hw/scripts/launch-eda.ps1` | Windows | 幂等启动客户端，确保有 alive 会话，返回 sessionId | 每轮开工 |
| `jlc-init/scripts/create-project.js` | 跨平台（编辑器内执行） | 建工程 + 改默认板 / 原理图 / PCB 命名（含兜底、回读重试、图纸校验、dryRun） | `jlc-init` 第 3 步 |
| `jlc-init/scripts/add-board.js` | 跨平台 | 同工程内新增一块板并改名（同样的兜底与防护） | `jlc-init` 场景 B |
| `jlc-init/scripts/check-project.js` | 跨平台 | 17 项只读体检（invoke 层，返回 `ok` / `checks` / `failures`） | `jlc-init` 第 4 步；任意阶段复查 |
| `jlc-init/scripts/check-project.ps1` | Windows | 体检外壳：验客户端与 alive 会话 → 调上面的 js → `exit 0/1` | `jlc-init` 第 4 步 |

路径都相对各自的 skill 目录（`jlc-hw` / `jlc-init`），随 skill 一起分发。`.ps1` 仅 Windows，`.js` 与宿主 OS 无关。

## 全流程与出口判据

每个阶段都有**硬验收**。验收不过，不进入下一阶段——回到本阶段修，不要"先往下走再回头补"。

| # | 阶段 | skill | 出口判据（可观测） |
|---|---|---|---|
| 0 | 建工程 | `jlc-init` | **工程名是用户亲口给的**（有提问记录，不是猜的）；工程 UUID 非空；回读的原理图/PCB 名与 `<工程名>-SCH` / `<工程名>-PCB` 一致（不区分大小写）；board 已关联 |
| 1 | 需求与器件 | `jlc-lib` | 每颗器件有 LCSC 号、封装名、实物尺寸三者对得上；无"待定"料 |
| 2 | 原理图 | `jlc-sch` | 网表导出成功；单端网络逐个已判读（NC 或补连）；电源域闭环 |
| 3 | 评审 | `jlc-review` | 问题表里"致命/高"全部关闭或书面接受 |
| 4 | PCB 布局布线 | `jlc-pcb` | 全部网络布通；板框/安装孔/天线净空符合结构约束 |
| 5 | 规则检查 | `jlc-drc` | DRC 0 违规；工艺风险清单逐条已处理 |
| 6 | BOM | `jlc-bom` | BOM 行数 = 网表元件数；每行有 LCSC 与替代信息 |
| 7 | 制造文件 | `jlc-fab` | Gerber/钻孔/坐标层对齐；下单参数与工艺页一致 |
| 8 | 上电调试 | `jlc-bringup` | 上电前阻抗实测记录；分步上电每步有实测值 |

跨阶段的改动，**从被改动的那个阶段重新验收**，不跳级：

```
改器件 → 从 2 重新走
改封装 → 从 2 重新走（网表名字不变但焊盘变了）
改布线 → 从 5 重新走
改 BOM 替代料 → 从 6 重新走（引脚兼容性要回到 1 复核）
```

## 全局铁律

1. **API 与命令一律现场查，绝不凭记忆**。API 与格式查本机 `lceda-pro doc api` / `doc format`，命令查 `--help`（客户端版本之间会变）。凭记忆写出来的名字通常"看起来对、跑起来 undefined"。
2. **单位先确认再算**：原理图坐标是 `0.01 inch`（10 mil），PCB 坐标是 `1 mil`。混用单位是最常见的"图放歪了"根因。
3. **先测量后布局**：符号引脚跨度、文字宽度一律现场读回（`getAllPinsByPrimitiveId`），不套用"0402 就是多少"的经验值。
4. **程序说通了不算通**：EDA 返回 success 只代表调用没报错。验收必须是网表、DRC 报告、导出图、万用表读数这类**外部可核对**的东西。
   改名/删除类接口的返回值**尤其不可信**（实测：`modifyPcbName` 返回 `true` 但名字没变；`deleteBoard` 返回 `false` 但板子没了）——一律「发起 → 等 → 回读 → 重试」，以读回的状态为准。
5. **改版优先重建**：版式级改动删页重建，比移动几十个图元可靠得多。
6. **不猜工艺参数**：最小线宽/间距/孔径/板厚能力查嘉立创当期工艺能力页，不背数字（数字会变）。
7. **凡需用户确认/选择的，一律用提问工具（DSH：`ask_user_question`），不要用文字问**。提问工具**在同一轮**把答案交回来，问完可以接着做；文字提问会把流程断成两轮。
   必须问的场合：工程名称、删/改名等破坏性操作、改哪个版本、替代料取哪个、要不要跳过某道验收。
   禁止自己替用户决定（起名、默认选一个、"我先按 X 做了"）。
8. **文档类 API 作用于「当前打开的工程」，不是你以为的那个 UUID**。`createProject` 只是新建，**`openProject` 之后必须回读 `getCurrentProjectInfo().uuid` 确认真的切过去了**——不确认就改名，会改到用户正开着的工程上（已经出过一次事故：把真实工程的板名改成了测试名）。

## 交接物协议

阶段之间只通过这四样东西交接，缺一样就说明上一阶段没做完：

| 交接物 | 来源 | 下游谁用 |
|---|---|---|
| **网表**（含单端网络清单） | 原理图导出 `Protel2` | 评审、PCB、BOM |
| **器件表**（位号 / 值 / 封装 / LCSC / 备注） | 器件选型 | 原理图、BOM |
| **DRC 报告** | PCB 规则检查 | 制造文件 |
| **下单文件包**（Gerber / 钻孔 / 坐标） | 制造文件导出 | 打样、贴片 |

## 常见编排（直接照抄）

**从零做一块板**
```
jlc-lib → jlc-sch → jlc-review → jlc-pcb → jlc-drc → jlc-bom → jlc-fab → jlc-bringup
```

**只改电源方案**
```
jlc-lib（新料号）→ jlc-sch（改图重出网表）→ jlc-pcb（局部改线）→ jlc-drc → jlc-bom → jlc-fab
```

**板子回来了，不工作**
```
jlc-bringup（先测再改）→ 定位到哪个阶段的问题，再回到该阶段
```

## 拒做清单

- 不在**没问过用户工程名称**的情况下建工程，也不替用户起名（`New Project`、`测试工程`、时间戳都不许）。
- 不调用**会弹模态框**的接口：`eda.sys_Dialog.*`、`copyProject`（等于"工程另存为"）、GUI 的另存为/导入导出对话框。模态框会挡住编辑器、把 `invoke` 卡到超时；要问用户就用宿主的提问工具。
- 不用 `copyProject` 代替改名——复制出来的叫 `<原名>_copy`，不是改名。
- 不为"赶进度"跳过网表核对或 DRC —— 省下的 10 分钟会在焊接后变成 2 天。
- 不在没有 LCSC 号的情况下出 BOM —— 下单时才发现"这个料买不到"。
- 不把"未验证"写成流程步骤。不确定就写"待验证"，并给出验证方法。
- 不在客户/同事没确认的情况下改动已发布版本的封装与位号（会打乱已有的装配图与固件引脚映射）。

