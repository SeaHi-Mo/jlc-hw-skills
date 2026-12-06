# 参考来源目录（分级）

> 站点可用性会变；表里标 ✅ 的是本机实拉过的（2026-12-06）。找不到时按 `jlc-ref` 的检索顺序往上退一级。

## T0 · 库内复用模块（最快，且与工程同生态）

| 来源 | 怎么取 | 擅长 | 坑 |
|---|---|---|---|
| 立创复用模块库（CBB） | `scripts/find-ref.js` → `lib_Cbb.search` | **芯片级参考电路**：功能描述 + 关键参数 + 接口网名 + 供电 + 封装 + 应用要点，一次全给 | **覆盖窄**；只到芯片级，不含整板方案 |
| 综合库器件 | 同上 → `lib_Device.search` / `getByLcscIds` | 符号、封装、3D、LCSC 号齐全，可直接交给 `jlc-lib`；多数带 **`datasheet` 链接**（立创商城查看页） | 链接可能为空；是查看页不是 PDF 正文（JS 渲染）；**没有价格与库存** |

**实测覆盖（2026-12-06，客户端 4.1.126）**

| 关键字 | 命中 |
|---|---|
| 降压 DC-DC | ✅（全库仅 5 个模块，全是降压：TMI3113B / LMR33630ADDAR / EA8212T6R / AP62250Z6-7 / MP1476GTF-Z） |
| MOS / 负载开关 | ❌（"MOS" 的命中来自降压描述里的 "MOSFET" 字样，假阳性且分数全负） |
| LDO / 晶振 / RS485 / 电平转换 | ❌ |
| 升压 / 锂电池充电 | ❌ |

→ 命中率不高，**落空就进 web**，别为找库内模块反复换词。完整覆盖表见 `SKILL.md` A6（此处不重复，避免两份分叉）。

**读成数据（agent 用，注意是写操作：会落图）**

```powershell
lceda-pro invoke --session <id> --code-file scripts/read-cbb.js --args '{"keyword":"降压","lcsc":"C841384"}'
```

`lcsc` 用来锁定 scan-cbb 命中的那颗；不传则取搜索第一条（可能是低分料）。

拿到 `description` / `components[]`（位号、型号、封装、LCSC、厂家、**datasheet URL**、BOM 分类）/ `nets[]`（网络名 + 引脚）。
实测 TMI3113B 模块：8 个器件、5 个网络，含 `VCC_IN → U1-1(EN) U1-4(IN) C1-2 H1-1` 这类精确连接。

**看图（只为人核对）**

```powershell
# 一次性工程当预览台
lceda-pro invoke --session <id> --code-file <jlc-init>/scripts/create-project.js --args '{"name":"REF预览"}'
# 放电路 + 出图
lceda-pro invoke --session <id> --code-file scripts/preview-cbb.js --args '{"keyword":"降压","out":"<abs>/ref.png"}'
```

内部走：`lib_Cbb.get` → `boards[0].schematic`（当图页引用）→ `placeCbbSchematicPage` → `zoomToAllPrimitives` → `getCurrentRenderedAreaImage` → `saveFileToFileSystem`。

实测样例（搜"降压"）：

```
C2889165-TMI3113B   → 1.0MHz 同步降压 DC-DC，输出 3A，输入 2.7-5.5V，SOT23-5
                      接口：VCC_IN / VCC_OUT / GND
                      应用要点：Vout=0.6×(1+R1/R2)；轻载 PFM；短路时 FB<300mV 降频限流
C841384-LMR33630ADDAR → 3.8-36V 输入、3A 同步降压，HSOIC-8，PG 开漏需上拉
```

这类描述可以作为卡片的"连接表 + 参数"来源；但**引脚编号与时序仍需 datasheet 复核**。

## T1 · 原厂一手（最高可信，可作依据）

| 来源 | 地址 | 擅长 | 坑 |
|---|---|---|---|
| 芯片 datasheet | 厂商官网 / 立创商城器件页 | Typical Application、电气参数、时序、Errata | 注意版本日期；不同封装的引脚表分开 |
| 厂商参考设计库 | 例：TI <https://www.ti.com/reference-designs/index.html> ✅ | 完整原理图 + BOM + 测试报告 | 面向评估板，未必是最小系统 |
| 应用笔记 / 设计指南 | 厂商官网 `app note` / `hardware design guidelines` | 布线与外围参数的经验规则 | 常给"推荐值范围"，具体值仍要算 |
| 勘误 Errata | 厂商官网 | 已知缺陷与规避接法 | 最容易漏，出问题优先查这里 |

## T2 · 官方开发板 / 模组手册（高可信）

| 来源 | 擅长 | 坑 |
|---|---|---|
| 厂商 EVB / 开发板原理图 | 最小系统、供电树、调试口 | 评估板常带一堆你没用的功能 |
| 模组 datasheet 的"应用电路"章节 | 天线净空、电源去耦、启动脚 | 模组厂给的参考电路针对模组，不是裸芯片 |
| 官方 SDK 仓库里的 `hardware/` 目录 | 配套原理图 PDF | 有的只有 PCB 没原理图 |

## T3 · 开源硬件平台（中，可参考但要复核）

| 来源 | 地址 | 擅长 | 坑 |
|---|---|---|---|
| 立创开源硬件平台 | <https://oshwhub.com/explore> ✅ | 嘉立创EDA 工程可直接导入；料号与立创库对得上；同生态、好落地 | 质量参差；常用扩展库料号；省略去耦/保护 |
| GitHub | 搜 `<型号> schematic` / `kicad` / `hardware` | 成熟项目、版本历史、issue 里的踩坑 | 先看 license；有些只放照片没源文件 |
| 芯片厂商官方 GitHub | 官方 demo 板 | 与 SDK 配套，更新较勤 | 需要区分官方账号与个人复刻 |

## T4 · 社区（低，只作线索）

| 来源 | 用途 | 明确不能做的事 |
|---|---|---|
| 论坛（如嘉立创社区 <https://www.jlc-bbs.com/oshwhub>） | 排错经验、真实翻车案例 | 不能当"设计依据" |
| 博客 / 视频 / 问答 | 快速建立直觉 | 不能直接抄参数 |
| AI 生成的电路描述 | 只会用来提示"可能要考虑什么" | **必须**回 datasheet 核实，模型会编接法 |

## 查询词模板

```
# 一手资料
<型号> datasheet filetype:pdf
<型号> typical application circuit
<型号> reference design
<型号> hardware design guidelines
<厂商> <系列> errata

# 开源工程
<型号> schematic site:oshwhub.com
<型号> kicad schematic github
<型号> 原理图 开源

# 排错
<型号> <现象> (不供电/发热/不起振)
```

## 判定"两个独立来源"

- ✅ 不同组织：datasheet + 开源工程
- ✅ 不同形式：EVB 原理图 + 应用笔记
- ❌ 同一张图的两次转载
- ❌ 同一作者的两个仓库
- ❌ 博客抄 datasheet 的示意（本质同一来源）
