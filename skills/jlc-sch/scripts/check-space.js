/**
 * jlc-sch / check-space.js
 *
 * **只读**：放置之前问一句"这块地方空不空"。
 * 给定要占用的矩形区域，返回它是否与现有**器件 / 符号 / 导线**冲突。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/check-space.js \
 *     --args '{"x":100,"y":700,"w":60,"h":40}' --timeout 90000
 *   # 可选 pageName；可选 pitch（自动找空位时的步进，默认 10）
 *
 * 判定：
 *   - 器件/符号：用引脚范围当 bbox（体积就在引脚之间）
 *   - 导线：扁平点列拆成线段，线段与矩形相交即冲突（含穿过）
 *   - 模块矩形框**不算冲突**（本来就往框里放）
 *
 * 返回：
 *   free      该区域是否可用
 *   hits[]    冲突对象（type/ref/坐标）
 *   suggest   若冲突，向右/向右下按 pitch 探测到的第一个空位（x,y）
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const RECT = {
  x: Number(args.x), y: Number(args.y),
  w: Number(args.w), h: Number(args.h),
};
const PITCH = Number.isFinite(Number(args.pitch)) ? Number(args.pitch) : 10;
// 器件 bbox 只由引脚决定：竖放两脚件引脚共线 → 宽度为 0，直接判重叠会漏。
// 统一向外膨胀 PAD（默认 8），把"符号本体"也算进去。
const PAD = Number.isFinite(Number(args.pad)) ? Number(args.pad) : 8;

// ── 整组探测（退耦电容组等）────────────────────────────────────
// group = { count, cols, pitchX, pitchY }
// 组的外接矩形 = (cols-1)*pitchX + w  ×  (rows-1)*pitchY + h
const GROUP = args.group && Number(args.group.count) > 0 ? args.group : null;
const GRP = GROUP ? (() => {
  const count = Math.max(1, Math.floor(Number(GROUP.count)));
  const cols = Math.max(1, Math.floor(Number(GROUP.cols) || count));
  const rows = Math.ceil(count / cols);
  const pitchX = Number.isFinite(Number(GROUP.pitchX)) ? Number(GROUP.pitchX) : 40;
  const pitchY = Number.isFinite(Number(GROUP.pitchY)) ? Number(GROUP.pitchY) : 60;
  return {
    count, cols, rows, pitchX, pitchY,
    w: (cols - 1) * pitchX + RECT.w,
    h: (rows - 1) * pitchY + RECT.h,
  };
})() : null;

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

if (!Number.isFinite(RECT.x) || !Number.isFinite(RECT.y) || !Number.isFinite(RECT.w) || !Number.isFinite(RECT.h)) {
  throw new Error('MISSING_ARG —— 需要 x,y,w,h（矩形左上坐标与宽高，单位 0.01 inch）');
}

/** 候选矩形：以 (x,y) 为左上，向右下扩展 */
const mkRect = (x, y, w, h) => ({ x1: x, y1: y - h, x2: x + w, y2: y });

const rectsOverlap = (a, b) => (Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 0)
  && (Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 0);

/** 线段与矩形是否相交（含端点在内、含穿过）*/
function segHitsRect(x1, y1, x2, y2, r) {
  // 完全在外：快速排除
  if (Math.max(x1, x2) < r.x1 || Math.min(x1, x2) > r.x2 || Math.max(y1, y2) < r.y1 || Math.min(y1, y2) > r.y2) return false;
  // 端点在内
  const inside = (px, py) => px >= r.x1 && px <= r.x2 && py >= r.y1 && py <= r.y2;
  if (inside(x1, y1) || inside(x2, y2)) return true;
  // 水平/垂直线段（本项目只画直角线）
  if (y1 === y2) return y1 >= r.y1 && y1 <= r.y2;     // 已确认 x 区间有交集
  if (x1 === x2) return x1 >= r.x1 && x1 <= r.x2;
  // 兜底：采样
  const steps = 20;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (inside(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) return true;
  }
  return false;
}

try {
  phase = 'locatePage';
  const sch = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
  const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()).filter((p) => p.parentSchematicUuid === sch.uuid);
  const page = PAGE_NAME ? pages.find((p) => String(p.name) === PAGE_NAME) : pages[0];
  if (!page) throw new Error('找不到图页「' + PAGE_NAME + '」');
  const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  try { if (eda.dmt_EditorControl.activateDocument) await eda.dmt_EditorControl.activateDocument(tabId); } catch (e) { /* 旧版本没有此接口 */ }
  await eda.dmt_EditorControl.waitForDocumentReady(tabId);

  phase = 'read';
  const comps = ((await eda.sch_PrimitiveComponent.getAll()) || [])
    .filter((c) => c.componentType === 'part' || c.componentType === 'netflag');
  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }

  // 器件与符号
  const items = [];
  for (const c of comps) {
    let pins = [];
    try { pins = (await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(c.primitiveId)) || []; } catch (e) { pins = []; }
    const xs = pins.map((p) => num(p.x)).filter((v) => v !== null);
    const ys = pins.map((p) => num(p.y)).filter((v) => v !== null);
    if (num(c.x) !== null) xs.push(c.x);
    if (num(c.y) !== null) ys.push(c.y);
    if (!xs.length || !ys.length) continue;
    // 只膨胀退化那一维（引脚共线时宽或高为 0），非退化维保持精确，避免双向膨胀造成假冲突
    let x1 = Math.min(...xs), x2 = Math.max(...xs);
    let y1 = Math.min(...ys), y2 = Math.max(...ys);
    if (x2 - x1 < 1) { x1 -= PAD; x2 += PAD; }
    if (y2 - y1 < 1) { y1 -= PAD; y2 += PAD; }
    items.push({
      ref: c.designator || (c.component && c.component.name) || c.componentType,
      kind: c.componentType,
      rect: { x1, y1, x2, y2 },
    });
  }

  // 导线 → 线段。wire.line 是**独立线段四元组** [x1,y1,x2,y2, …]，必须 i+=4，
  // 否则会滑动出不存在的斜线段，造成假冲突（实测探针里唯一命中就是伪造的斜线）。
  const segs = [];
  for (const w of wires) {
    const line = w.line;
    if (!Array.isArray(line) || line.length < 4) continue;
    for (let i = 0; i + 3 < line.length; i += 4) {
      segs.push([line[i], line[i + 1], line[i + 2], line[i + 3]]);
    }
  }

  phase = 'probe';
  const test = (r) => {
    const hits = [];
    for (const it of items) if (rectsOverlap(r, it.rect)) hits.push({ type: it.kind, ref: it.ref, box: it.rect });
    for (const s of segs) if (segHitsRect(s[0], s[1], s[2], s[3], r)) hits.push({ type: 'wire', ref: 'seg', seg: s });
    return hits;
  };

  // 单件尺寸；整组探测时用组的外接矩形
  const W = GRP ? GRP.w : RECT.w;
  const H = GRP ? GRP.h : RECT.h;

  const cand = mkRect(RECT.x, RECT.y, W, H);
  const hits = test(cand);

  // 找空位：先向右、再向下
  let suggest = null;
  if (hits.length) {
    outer:
    for (let dy = 0; dy <= 200; dy += PITCH) {
      for (let dx = PITCH; dx <= 600; dx += PITCH) {
        const r = mkRect(RECT.x + dx, RECT.y - dy, W, H);
        if (test(r).length === 0) { suggest = { x: RECT.x + dx, y: RECT.y - dy }; break outer; }
      }
    }
  }

  return {
    ok: true,
    editorVersion,
    page: page.name,
    area: { x: RECT.x, y: RECT.y, w: W, h: H },
    group: GRP ? {
      count: GRP.count, cols: GRP.cols, rows: GRP.rows,
      pitchX: GRP.pitchX, pitchY: GRP.pitchY,
      note: '整组外接矩形；建议用 suggest 或自己挪整组，不要拆散',
    } : null,
    free: hits.length === 0,
    hits: hits.slice(0, 12),
    hitCount: hits.length,
    suggest,
    counts: { items: items.length, wires: wires.length, segments: segs.length },
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
