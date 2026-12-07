/**
 * jlc-sch / place-labels.js
 *
 * 符号名称（Name / Global Net Name）摆位算法——**尺寸全部来自 CLI 实测，不做估算**。
 *
 * 尺寸来源：
 *   - 文字 / 符号 / 器件文字的包围盒：`eda.sch_Primitive.getPrimitivesBBox([primitiveId])`
 *     → { minX, minY, maxX, maxY }（beta 接口，实测可用）
 *   - 器件本体：`sch_SourcePin.getGeometry(...)` → pins[0].bodyBBox
 *   - 导线：`sch_PrimitiveWire.getAll()` 的 line（4 元组扁平数组，步长 4）
 *
 * 摆位规则（由用户手工结果反推，见 SKILL）：
 *   标签沿**本体方向**摆在符号末端之外，垂直轴上居中：
 *     flag 横放 20 / 竖放 25；port 55
 *   冲突时：垂直微调 ±12/±20/±28 → 半径 ×1.35 / ×1.7 → 仍不行记 kept（保持原位）
 *
 * 用法：
 *   --args '{"pageName":"主控"}'             # 只算
 *   --args '{"pageName":"主控","apply":true}' # 写入
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const APPLY = args.apply === true;
const EPS = 1.5;

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

// 本体方向（与连接点相反）
const BODY = {
  power: { 0: [0, 1], 90: [-1, 0], 180: [0, -1], 270: [1, 0] },
  ground: { 0: [0, -1], 90: [1, 0], 180: [0, 1], 270: [-1, 0] },
  port: { 0: [1, 0], 90: [0, -1], 180: [-1, 0], 270: [0, 1] },
};
const overlap = (a, b) => (Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > EPS)
  && (Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > EPS);

try {
  phase = 'locatePage';
  const proj = await eda.dmt_Project.getCurrentProjectInfo();
  if (!proj) throw new Error('没有打开的工程');
  const sch = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
  const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()).filter((p) => p.parentSchematicUuid === sch.uuid);
  const page = PAGE_NAME ? pages.find((p) => String(p.name) === PAGE_NAME) : pages[0];
  if (!page) throw new Error('找不到图页「' + PAGE_NAME + '」；现有：' + pages.map((p) => p.name).join(' / '));
  const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  try { if (eda.dmt_EditorControl.activateDocument) await eda.dmt_EditorControl.activateDocument(tabId); } catch (e) { /* 旧版本 */ }
  await eda.dmt_EditorControl.waitForDocumentReady(tabId);

  phase = 'read';
  const comps = (await eda.sch_PrimitiveComponent.getAll()) || [];
  const parts = comps.filter((c) => c.componentType === 'part');
  const syms = comps.filter((c) => c.componentType === 'netflag' || c.componentType === 'netport');
  let wires = [], attrs = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }
  try { attrs = (await eda.sch_PrimitiveAttribute.getAll()) || []; } catch (e) { attrs = []; }

  // 实测包围盒（失败返回 null，调用方跳过该障碍）
  const bboxCache = new Map();
  const measure = async (id) => {
    const key = String(id);
    if (bboxCache.has(key)) return bboxCache.get(key);
    let box = null;
    try {
      const b = await eda.sch_Primitive.getPrimitivesBBox([id]);
      if (b && isFinite(b.minX) && isFinite(b.maxX)) {
        box = { x1: b.minX, y1: b.minY, x2: b.maxX, y2: b.maxY, w: b.maxX - b.minX, h: b.maxY - b.minY };
      }
    } catch (e) { box = null; }
    bboxCache.set(key, box);
    return box;
  };

  phase = 'measure';
  const obstacles = [];

  // 器件本体（来自引脚几何）
  for (const d of parts) {
    let body = null;
    try {
      const g = await eda.sch_SourcePin.getGeometry({ projectId: proj.uuid, schematicName: sch.name, pageName: page.name, primitiveId: d.primitiveId });
      const ps = (g && g.ok && g.value) ? g.value : [];
      body = (ps.length && ps[0].bodyBBox) ? ps[0].bodyBBox : null;
    } catch (e) { body = null; }
    if (body) obstacles.push({ kind: 'device', ref: d.designator, x1: body.minX, y1: body.minY, x2: body.maxX, y2: body.maxY });
  }

  // 导线
  for (const w of wires) {
    const L = w.line;
    if (!Array.isArray(L) || L.length < 4) continue;
    for (let i = 0; i + 3 < L.length; i += 4) {
      const [x1, y1, x2, y2] = [L[i], L[i + 1], L[i + 2], L[i + 3]];
      obstacles.push({ kind: 'wire', x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) });
    }
  }

  // 器件文字（位号 / 型号 / 值）——实测包围盒
  const partIds = new Set(parts.map((p) => String(p.primitiveId)));
  for (const a of attrs) {
    if (!partIds.has(String(a.parentPrimitiveId))) continue;
    if (!/Designator|^Name$|^Value$|Manufacturer Part/.test(String(a.key || ''))) continue;
    if (!String(a.value || '').trim()) continue;
    const b = await measure(a.primitiveId);
    if (b) obstacles.push({ kind: 'part-text', ref: String(a.value), x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 });
  }

  // **引脚名 / 引脚号文字**也是障碍——否则标签会压在 PA14/SWCLK 这类脚名上（实测踩过）
  for (const a of attrs) {
    const k = String(a.key || '');
    if (k !== 'Pin Name' && k !== 'Pin Number') continue;
    if (!String(a.value || '').trim()) continue;
    const b = await measure(a.primitiveId);
    if (b) obstacles.push({ kind: 'pin-text', ref: String(a.value), x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 });
  }

  // 符号自身（实测包围盒）+ 待摆标签
  const jobs = [];
  for (const s of syms) {
    const isPort = s.componentType === 'netport';
    const kind = isPort ? 'port'
      : (String((s.component && s.component.name) || '').toLowerCase().indexOf('ground') >= 0 ? 'ground' : 'power');
    const dir = (BODY[kind] && BODY[kind][s.rotation]) || [0, 1];

    const sb = await measure(s.primitiveId);
    if (sb) obstacles.push({ kind: isPort ? 'symbol-port' : 'symbol', owner: String(s.primitiveId), ref: s.net || s.name, x1: sb.x1, y1: sb.y1, x2: sb.x2, y2: sb.y2 });

    const mine = attrs.filter((a) => String(a.parentPrimitiveId) === String(s.primitiveId)
      && (String(a.key) === 'Name' || String(a.key) === 'Global Net Name')
      && String(a.value || '').trim());
    for (const at of mine) {
      const tb = await measure(at.primitiveId);
      if (!tb) continue;
      // 文字框中心相对 (x,y) 的偏移：让"目标中心"可以被精确落到坐标上
      const cx = (tb.x1 + tb.x2) / 2, cy = (tb.y1 + tb.y2) / 2;
      const ax = num(at.x), ay = num(at.y);
      jobs.push({
        attrId: at.primitiveId, text: String(at.value), anchor: { x: s.x, y: s.y },
        bodyDir: dir, symKind: kind, net: s.net || s.name, symbolId: String(s.primitiveId),
        w: tb.w, h: tb.h, offX: (ax === null ? 0 : cx - ax), offY: (ay === null ? 0 : cy - ay),
      });
    }
  }

  // 同一符号的 Name 与 Global Net Name 合并（同一框，一起挪）
  const byKey = new Map();
  for (const j of jobs) {
    const k = String(j.anchor.x) + ',' + String(j.anchor.y) + '|' + j.symbolId;
    if (byKey.has(k)) { byKey.get(k).attrs.push(j.attrId); continue; }
    j.attrs = [j.attrId];
    byKey.set(k, j);
  }
  const uniq = [...byKey.values()].sort((a, b) => (a.anchor.x - b.anchor.x) || (a.anchor.y - b.anchor.y));

  phase = 'solve';
  const placed = [], failed = [], kept = [];
  const occupied = obstacles.slice();

  for (const j of uniq) {
    const d = j.bodyDir || [0, 1];
    const perp = [-d[1], d[0]];
    const base = j.symKind === 'port' ? 55 : (Math.abs(d[1]) > 0.5 ? 25 : 20);

    // 目标点 = 文字**中心**的位置；坐标 = 目标点 - 中心偏移
    const cands = [];
    for (const scale of [1, 1.35, 1.7]) {
      const D = base * scale;
      const bx = j.anchor.x + d[0] * D, by = j.anchor.y + d[1] * D;
      cands.push([bx, by]);
      for (const off of [12, 20, 28]) {
        cands.push([bx + perp[0] * off, by + perp[1] * off]);
        cands.push([bx - perp[0] * off, by - perp[1] * off]);
      }
    }

    const skipKind = j.symKind === 'port' ? new Set(['symbol-port']) : new Set();
    let best = null, blockedBy = null;
    for (const [cx, cy] of cands) {
      const box = { x1: cx - j.w / 2, x2: cx + j.w / 2, y1: cy - j.h / 2, y2: cy + j.h / 2 };
      const hits = occupied.filter((o) => {
        if (skipKind.has(o.kind)) return false;
        if (o.owner && o.owner === j.symbolId) return false;   // 自己的符号不算
        return overlap(box, o);
      });
      if (hits.length) {
        if (!best) blockedBy = hits.map((o) => o.kind + (o.ref ? ':' + o.ref : ''));
        continue;
      }
      best = { cx, cy, box };
      break;
    }
    if (!best) { kept.push({ text: j.text, net: j.net, why: '无可用位（保持原位）' }); continue; }
    occupied.push(best.box);
    placed.push({
      text: j.text, net: j.net,
      x: +(best.cx - j.offX).toFixed(2), y: +(best.cy - j.offY).toFixed(2),
      radius: Math.round(Math.hypot(best.cx - j.anchor.x, best.cy - j.anchor.y)),
      attrs: j.attrs, blockedBy: blockedBy || undefined,
    });
  }

  // 自检：标签两两判交（用实测尺寸）
  phase = 'verify';
  const overlapsAfter = [];
  const sizes = new Map(uniq.map((u) => [String(u.attrs[0]), { w: u.w, h: u.h }]));
  for (let i = 0; i < placed.length; i++) {
    for (let k = i + 1; k < placed.length; k++) {
      const sa = sizes.get(String(placed[i].attrs[0])) || { w: 14, h: 8 };
      const sb = sizes.get(String(placed[k].attrs[0])) || { w: 14, h: 8 };
      const a = { x1: placed[i].x - sa.w / 2, x2: placed[i].x + sa.w / 2, y1: placed[i].y - sa.h / 2, y2: placed[i].y + sa.h / 2 };
      const b = { x1: placed[k].x - sb.w / 2, x2: placed[k].x + sb.w / 2, y1: placed[k].y - sb.h / 2, y2: placed[k].y + sb.h / 2 };
      if (overlap(a, b)) overlapsAfter.push([placed[i].text + '@' + placed[i].net, placed[k].text + '@' + placed[k].net]);
    }
  }

  phase = 'apply';
  let written = 0;
  if (APPLY) {
    for (const p of placed) {
      for (const id of p.attrs) {
        try {
          const ap = (await eda.sch_PrimitiveAttribute.get([id]))[0];
          const a = ap.toAsync();
          a.setState_Rotation(0);
          a.setState_X(p.x);
          a.setState_Y(p.y);
          await a.done();
          written++;
        } catch (e) { /* 单个失败不致命 */ }
      }
    }
    if (written) { try { await eda.sch_Document.save(); } catch (e) { /* 忽略 */ } }
  }

  return {
    ok: true,
    editorVersion,
    page: page.name,
    counts: { symbols: syms.length, labels: uniq.length, obstacles: obstacles.length },
    placed, failed, kept, overlapsAfter,
    written: APPLY ? written : null,
    note: APPLY ? '已按实测尺寸摆放并保存' : '仅计算；加 "apply":true 才写盘',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
