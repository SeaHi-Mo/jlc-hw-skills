/**
 * jlc-sch / check-layout.js
 *
 * **只读**：画完之后的版面自查。间距没有"标准值"，所以这里不判间距合不合规，
 * 只回答三个能客观判断的问题：
 *   1. 器件（含电源/地符号）之间有没有**几何重叠**
 *   2. 有没有图元**超出可用区**（A4 内缩 20：x∈[20,1150] y∈[20,805]）
 *   3. 有没有**零长导线**（[x,y,x,y]，会让图面看起来有连接线，实际没有）
 *
 * 文字压盖（位号/参数与邻近文字叠字）**无法可靠自动判断** —— 必须导 PNG 人眼看。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/check-layout.js \
 *     --args '{"pageName":"P1"}' --timeout 90000
 *
 * 返回：
 *   overlaps[]   重叠对：两个图元的 id/位号/bbox 与重叠面积
 *   outOfSheet[] 越界图元
 *   zeroLengthWires  零长线段数
 *   verdict      一句话结论（ok / 需要人工看图）
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const MARGIN = Number.isFinite(Number(args.margin)) ? Number(args.margin) : 20;

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

const SHEET_W = 1170, SHEET_H = 825;   // A4，单位 0.01 inch

try {
  phase = 'locatePage';
  const sch = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
  if (!sch) throw new Error('当前没有原理图');
  const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()).filter((p) => p.parentSchematicUuid === sch.uuid);
  const page = PAGE_NAME ? pages.find((p) => String(p.name) === PAGE_NAME) : pages[0];
  if (!page) throw new Error('找不到图页「' + PAGE_NAME + '」，现有：' + pages.map((p) => p.name).join(' / '));
  const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  await eda.dmt_EditorControl.waitForDocumentReady(tabId);

  // ── 图元 ────────────────────────────────────────────────────────
  phase = 'read';
  const comps = ((await eda.sch_PrimitiveComponent.getAll()) || [])
    .filter((c) => c.componentType === 'part' || c.componentType === 'netflag');
  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }

  // 每个图元的 bbox：用它的引脚范围（两脚件的体积就在引脚之间；符号也同理）
  const items = [];
  for (const c of comps) {
    let pins = [];
    try { pins = (await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(c.primitiveId)) || []; } catch (e) { pins = []; }
    const xs = pins.map((p) => num(p.x)).filter((v) => v !== null);
    const ys = pins.map((p) => num(p.y)).filter((v) => v !== null);
    const cx = num(c.x), cy = num(c.y);
    if (cx !== null) xs.push(cx);
    if (cy !== null) ys.push(cy);
    if (!xs.length || !ys.length) continue;
    items.push({
      id: c.primitiveId,
      ref: c.designator || (c.component && c.component.name) || c.componentType,
      kind: c.componentType,
      bbox: { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) },
    });
  }

  // ── 重叠判定 ────────────────────────────────────────────────────
  phase = 'overlap';
  const overlaps = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i].bbox, b = items[j].bbox;
      const ox = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
      const oy = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
      // 只有"面积重叠"才算；边缘相切（=0）是正常贴合
      if (ox > 0 && oy > 0) {
        overlaps.push({
          a: items[i].ref, b: items[j].ref,
          area: Number((ox * oy).toFixed(1)),
          aBbox: items[i].bbox, bBbox: items[j].bbox,
        });
      }
    }
  }

  // ── 越界 ────────────────────────────────────────────────────────
  phase = 'bounds';
  const outOfSheet = items.filter((it) => {
    const b = it.bbox;
    return b.x1 < MARGIN || b.y1 < MARGIN || b.x2 > SHEET_W - MARGIN || b.y2 > SHEET_H - MARGIN;
  }).map((it) => ({ ref: it.ref, bbox: it.bbox }));

  // ── 零长导线 ────────────────────────────────────────────────────
  // 注意：wire.line 是**扁平点列** [x1,y1,x2,y2,x3,y3,…]，不是 [[x1,y1,x2,y2], …]
  phase = 'wires';
  let zeroLen = 0;
  const zeroSamples = [];
  for (const w of wires) {
    const line = w.line;
    if (!Array.isArray(line) || line.length < 4) continue;
    for (let i = 0; i + 3 < line.length; i += 2) {
      if (line[i] === line[i + 2] && line[i + 1] === line[i + 3]) {
        zeroLen++;
        if (zeroSamples.length < 5) zeroSamples.push([line[i], line[i + 1]]);
      }
    }
  }

  return {
    ok: true,
    editorVersion,
    page: page.name,
    counts: { items: items.length, wires: wires.length },
    overlaps,
    outOfSheet,
    zeroLengthWires: zeroLen,
    zeroLengthSamples: zeroSamples,
    textOverlap: 'NOT_CHECKED —— 文字压盖必须导 PNG 人眼看，脚本判不了',
    verdict: overlaps.length === 0 && outOfSheet.length === 0
      ? '几何无重叠、无越界；仍需导图目视确认文字不压盖'
      : '有几何问题，先修再目视',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
