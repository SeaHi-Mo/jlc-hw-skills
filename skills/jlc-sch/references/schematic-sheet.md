# 图纸与标题栏：一律用 `Sheet-Symbol_A4`

## 规则

**所有原理图图页优先使用图纸元件 `Sheet-Symbol_A4`。** 新建图页后必须校验，不是它就换掉——不要用其它尺寸/样式的图纸符号，除非用户明确要求。

`Sheet-Symbol_A4` 就是图框本体：A4（`1170 × 825`，单位 10 mil）、边框分区 `6 × 4`、标题栏在右下角。

**边框与明细表都是默认启用的，不要关掉：**

| 项 | 默认 | 回读位置 | 规则 |
|---|---|---|---|
| 边框 | **启用** | `titleBlockData.Border.value === "1"` | 不要关；关了几何界线、分区、定位都没了 |
| 明细表（标题栏） | **显示** | `showTitleBlock === true` | 不要关；写明细项时第一个参数 **必须传 `true`** |

## 校验（新建页面后立刻做）

```javascript
const page = await eda.dmt_Schematic.getSchematicPageInfo(pageUuid);
const tb = page?.titleBlockData || {};

const symbol = tb.Symbol?.value;              // 期望 'Sheet-Symbol_A4'
const size = tb['Page Size']?.value;          // 期望 'A4'
const border = tb.Border?.value;              // 期望 '1'（边框启用）
const titleBlockShown = page?.showTitleBlock; // 期望 true（明细表显示）

if (symbol !== 'Sheet-Symbol_A4') throw new Error('图纸元件不是 Sheet-Symbol_A4：' + symbol);
if (size !== 'A4') throw new Error('图纸尺寸不是 A4：' + size);
if (border !== '1') throw new Error('边框未启用：' + border);
if (titleBlockShown !== true) throw new Error('明细表未显示');
```

实测回读的结构（客户端 4.1.126，你工程里的 A4 图页）：

```json
{
  "Symbol": { "value": "Sheet-Symbol_A4" },
  "Page Size": { "value": "A4" },
  "Width":  { "value": 1170 },
  "Height": { "value": 825 },
  "X Region Count": { "value": 6 },
  "Y Region Count": { "value": 4 },
  "Border": { "value": "1" },
  "Title Block Position": { "value": "3" }
}
```

**图纸元件不对时不要硬改**：`Symbol` 不是可写明细项（写未知 key 会抛 `INVALID_PARAM`）。正确做法是**删掉该图页、新建一页**，再重新校验；如果新建后仍不是 `Sheet-Symbol_A4`，**停下来问用户**（说明客户端默认图纸不是它），不要反复删建。

> "新建页面默认就是 `Sheet-Symbol_A4`"这一点我们只在本机现有图页上验证过（确实为 `Sheet-Symbol_A4`），**新页的默认值未单独实测**——所以规则是"校验 + 不合格就重建 + 还不行就问"，而不是假设它对。

## 标题栏（明细表）字段

### 可写字段

| 写入 key | 含义 | 建议值 |
|---|---|---|
| `Size` | 图纸尺寸（**写入专用 key**，回读里不出现） | `A4` |
| `Version` | 版本 | `V1.0` |
| `Company` | 公司 | 留空或按用户 |
| `Drawed` | 绘制 | **留空**（人工签） |
| `Reviewed` | 审阅 | **留空**（人工签） |
| `Part Number` | 物料编码 | 留空或按需 |

### 只读派生字段（不要试图写）

`@Project Name`、`@Schematic Name`、`@Board Name`、`@Page Name`、`@Page No`、`@Page Count`、`@Create Date`、`@Create Time`、`@Update Date`、`@Update Time`。
这些由工程名/原理图名/图页名/日期自动带出——想改标题栏上的名字，去改**原理图名或工程名**，不是改这里。

> 图示的 A4 标题栏：`原理图 = <工程名>-SCH`、`图页 = P1`、`版本 V1.0`、`尺寸 A4`、`页 1 共 1`、右下大字是 `@Project Name`（工程名）。

## 写入方式

```javascript
// 第一个参数 showTitleBlock 必须传 true（保持明细表显示，默认就是显示）
// 每个明细项必须同时给 showTitle / showValue（布尔，缺一抛 INVALID_PARAM）
const ok = await eda.dmt_Schematic.modifySchematicPageTitleBlock(true, {
  Version: { showTitle: false, showValue: true, value: 'V1.0' },
  Drawed:  { showTitle: false, showValue: true, value: '' },
  Reviewed:{ showTitle: false, showValue: true, value: '' },
});
if (!ok) throw new Error('标题栏写入失败');
```

## 坑

1. **只传要改的项**：未传的项保持当前值，不会被清空——但也不要传一堆没意义的空值。
2. **第一个参数是明细表开关**：`modifySchematicPageTitleBlock(showTitleBlock, data)`。写明细项时**必须传 `true`**；传 `false` 会把整个标题栏关掉（默认是显示的）。
3. **`showTitle` / `showValue` 必填且必须是布尔**，缺失或类型错 → `INVALID_PARAM`。
4. **未知 key 会抛错**（`INVALID_TITLE_BLOCK_ITEM`，`details.availableKeys` 回带可用 key），不再静默丢弃——所以 key 一律从 `getSchematicPageInfo().titleBlockData` 里抄，不凭记忆。
5. **文档必须激活到具体图页**：什么都没开、或激活的是原理图根节点 → `DOCUMENT_NOT_ACTIVE`；明细表定义还没回读就绪 → `DOCUMENT_NOT_READY`（先 `openDocument` + `waitForDocumentReady`）。
6. **尺寸是硬约束**：A4 = `1170 × 825`（10 mil）；`Size` 传非法值在内核层会抛 `TypeError`。
7. **写入/回读的 key 名不一样**：写 `Size`，读 `Page Size`。
8. **别从 `getSchematicInfo()` / `getAllBoardsInfo()` 里取明细表**：那里的 `page[i].titleBlockData` 是**空对象**（实测），`showTitleBlock` 也不在 `titleBlockData` 里面，而在 page 对象顶层。完整明细必须用 `getSchematicPageInfo(pageUuid)`。

