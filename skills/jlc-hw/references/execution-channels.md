# 执行通道：CLI / bridge / MCP

三条通道都能让 agent 操作编辑器，选哪条**只看任务形态**，不要混用。

| 通道 | 入口 | 适合 | 不适合 |
|---|---|---|---|
| **CLI**（`easyeda-cli` skill） | 可执行文件 `lceda-pro`（国内）/ `easyeda-pro`（国际） | 脚本化、批处理：开工程、读写 Source API、导出网表/BOM/Gerber/STEP/截图、会话管理 | 需要实时人工交互调试 |
| **bridge**（`easyeda-api` skill） | `http://localhost:49620` | 编辑器内 JS、扩展开发调试、事件式交互 | 无人值守批处理（依赖人手把窗口开着） |
| **MCP** | `lceda-pro --mcp http --port <n>` | 把编辑器能力挂成 agent 工具 | 需要自己管端口与生命周期 |

## 首选 CLI

**顺序固定**：探测 → 探活 → 看帮助 → 再动手。

```powershell
# 1. 探测安装（easyeda-cli skill 自带脚本，只读）
powershell -NoProfile -ExecutionPolicy Bypass -File "$HOME\.agents\skills\easyeda-cli\scripts\detect-easyeda-cli.ps1" -Text

# 2. 探活：JSON，connected=false 表示端点活着但编辑器没开
& lceda-pro doctor | Out-String

# 3. 命令一律现场发现，不凭记忆
& lceda-pro --help | Out-String
& lceda-pro session --help | Out-String
& lceda-pro doc api --help | Out-String
```

`doctor` 返回 `{"ok":true,"value":{"endpoint":"JLCEDAPro…","connected":false}}` 时：CLI 侧正常，**下一步是 `lceda-pro open` 开工程或裸编辑器**，不是去查端口。

## 硬约束（实测）

1. **PowerShell 抓不到这个程序的 stdout**。`$x = & lceda-pro --help` 和 `& lceda-pro --help > out.txt` 都会得到空——
   必须用管道 `& lceda-pro … | Out-String`，或 `Start-Process -Wait -RedirectStandardOutput`。
   这是"命令明明跑了却什么都拿不到"的第一号原因。
2. **`ok:true` 只代表代码跑完了**，不代表操作成功。判据看 `value` 字段与产物文件。
3. **发行版决定可执行文件名**：国内 `lceda-pro`，国际 `easyeda-pro`。写死一个换机器就失效。
4. **会话卫生**：agent 自己 `open` 出来的会话要自己关——`session list` 看，`session close <id>` 关（`--destroy` 一并关窗口）。
   `session abort` 是最后手段：会直接杀窗口，**未保存的编辑丢失**。
5. **版本门槛**：CLI 需 v4.1.70+；Source API 需 v4.1.83+；落盘等待 v4.1.106+；画布一致性等待 v4.1.118+。
   低于门槛时"命令存在但结果不对"，比命令不存在更难查。

## 通道切换的判据

- 要**导出东西**（网表/BOM/Gerber/STEP/截图）→ CLI，这是它最强的部分。
- 要**在编辑器里逐图元调试**或写扩展 → bridge。
- 要在同一进程里**反复调用**且不想每次 fork 进程 → MCP。
- 三条都要"先确认环境再动手"，不允许直接调用。

## 与 easyeda-api 的分工

`easyeda-api` 是 API 事实源（类名、方法签名、枚举、文件格式）。CLI 的 `doc` 命令族能在**本机版本**上查同一批东西：

```powershell
& lceda-pro doc api --search <keyword> | Out-String   # 找 API
& lceda-pro doc format --search <keyword> | Out-String # 找格式类型
& lceda-pro format validate <file> | Out-String        # 校验自己写出来的 eprj3 源文本
```

`doc api` 的真实用法（实测 `--help`）：

```
lceda-pro doc api                                    # 列出 eda 命名空间下所有类
lceda-pro doc api --search createBoard               # 按关键字找类/方法
lceda-pro doc api --class-name DMT_Board             # 列某个类的方法
lceda-pro doc api --class-name DMT_Board --method-name createBoard   # 看单个方法
```

`--search` 与 `--class-name` / `--method-name` **互斥**，不要组合。`doc api surface` 这种写法不存在（会报 `DOC_QUERY_FAILED`）——所以先 `--help`，别推演参数形态。

顶层 `--search` 找的是**命令**，不是 API：

```powershell
& lceda-pro --search netlist | Out-String   # 列 doc.api / doc.format / session.* 等匹配命令
```

**两处冲突时以 `doc`（本机版本）为准**——`easyeda-api` 的参考可能落后于客户端版本。
