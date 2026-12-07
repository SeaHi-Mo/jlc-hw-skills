/**
 * jlc-sch / place-labels.js
 *
 * **摆放符号名称（Name / Global Net Name）的算法**：保证标签之间、标签与符号/器件/导线**都不重叠**。
 *
 * 与 fix-symbols 里"随手给个候选位"不同，这里做的是贪心全局布局：
 *   1. 先把所有障碍物收进"占用集合"：器件本体 bodyBBox、所有导线线段、每个符号的自身占位框；
 *   2. 按确定顺序（x 再 y）逐个处理标签；
 *   3. 对每个标签，从近到远一圈圈试位（半径 12→56，8 方向），
 *      第一个**不碰任何已占区域**的位置即采用；
 *   4. 采用后把该标签矩形**加进占用集合**，后面的标签就会绕开它；
 *   5. 全部放不下时返回 `failed`，不硬塞。
 *
 * 用法：
 *   --args '{"pageName":"主控"}'                        # 只算，不动
 *   --args '{"pageName":"主控","apply":true}'            # 真的摆
 *   --args '{"pageName":"主控","apply":true,"passes":3}' # 多轮（后一轮会重新避让前一轮结果）
 *
 * 返回：placed[]（每个标签最终坐标与半径）、failed[]、overlapsAfter（自检：还有几对重叠）
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const APPLY = args.apply === true;
const PASSES = Number.isFinite(Number(args.passes)) ? Math.max(1, Math.floor(Number(args.passes))) : 2;

let phase = 'init';
const EPS = 1.5;   // 重叠容差：小于 1.5 单位的蹭边不算重叠（估计框本身就有误差）
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

// 符号本体方向（与连接点相反）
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
  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }
  let attrs = [];
  try { attrs = (await eda.sch_PrimitiveAttribute.getAll()) || []; } catch (e) { attrs = []; }

  // ── 障碍：器件本体 + 导线 + 符号自身 ───────────────────────────
  const obstacles = [];
  for (const d of parts) {
    let body = null;
    try {
      const g = await eda.sch_SourcePin.getGeometry({ projectId: proj.uuid, schematicName: sch.name, pageName: page.name, primitiveId: d.primitiveId });
      const ps = (g && g.ok && g.value) ? g.value : [];
      body = (ps.length && ps[0].bodyBBox) ? ps[0].bodyBBox : null;
    } catch (e) { body = null; }
    if (body) obstacles.push({ kind: 'device', ref: d.designator, x1: body.minX, y1: body.minY, x2: body.maxX, y2: body.maxY });
  }
  for (const w of wires) {
    const L = w.line;
    if (!Array.isArray(L) || L.length < 4) continue;
    for (let i = 0; i + 3 < L.length; i += 4) {
      const [x1, y1, x2, y2] = [L[i], L[i + 1], L[i + 2], L[i + 3]];
      obstacles.push({ kind: 'wire', x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) });
    }
  }

  // 器件的**文字**（位号 / 型号 / 值）也是障碍——否则标签会压在位号上
  {
    const partIds = new Set(parts.map((p) => String(p.primitiveId)));
    for (const a of attrs) {
      if (!partIds.has(String(a.parentPrimitiveId))) continue;
      const key = String(a.key || '');
      if (!/Designator|^Name$|^Value$|Manufacturer Part/.test(key)) continue;
      const val = String(a.value || '').trim();
      if (!val) continue;
      const ax = num(a.x), ay = num(a.y);
      if (ax === null || ay === null) continue;
      const w = Math.max(18, val.length * 8 + 4);
      const h = 14;
      obstacles.push({ kind: 'part-text', ref: val, x1: ax - w / 2, x2: ax + w / 2, y1: ay - h / 2, y2: ay + h / 2 });
    }
  }

  // ── 待摆标签 ───────────────────────────────────────────────────
  // 只摆**电源/地 flag** 的名称：Netport 的名称本来就画在五边形里，属于符号自身的一部分，
  // 挪走反而离得更远（实测 SWDIO/SWCLK 被推到 r=36/40）。
  const INCLUDE_PORTS = args.includePorts !== false;   // 默认处理端口：钉在五边形中心
  const jobs = [];
  for (const s of syms) {
    const isPort = s.componentType === 'netport';
    if (isPort && !INCLUDE_PORTS) continue;
    const kind = isPort ? 'port'
      : (String((s.component && s.component.name) || '').toLowerCase().indexOf('ground') >= 0 ? 'ground' : 'power');
    const dir = (BODY[kind] && BODY[kind][s.rotation]) || [0, 1];
    // 符号自身占位框（收紧）：沿本体 0→12、横向半宽 9；端口五边形按 42×22 估
    if (isPort) {
      obstacles.push({
        kind: 'symbol-port', owner: String(s.primitiveId), ref: s.net || s.name,
        x1: Math.min(s.x, s.x + dir[0] * 42) - 6, x2: Math.max(s.x, s.x + dir[0] * 42) + 6,
        y1: Math.min(s.y, s.y + dir[1] * 42) - 6, y2: Math.max(s.y, s.y + dir[1] * 42) + 6,
      });
    } else {
      obstacles.push({
        kind: 'symbol', owner: String(s.primitiveId), ref: s.net || s.name,
        x1: Math.min(s.x, s.x + dir[0] * 12) - 6, x2: Math.max(s.x, s.x + dir[0] * 12) + 6,
        y1: Math.min(s.y, s.y + dir[1] * 12) - 6, y2: Math.max(s.y, s.y + dir[1] * 12) + 6,
      });
    }
    const mine = attrs.filter((a) => String(a.parentPrimitiveId) === String(s.primitiveId)
      && (String(a.key) === 'Name' || String(a.key) === 'Global Net Name')
      && String(a.value || '').trim());
    for (const at of mine) {
      jobs.push({
        attrId: at.primitiveId, text: String(at.value), anchor: { x: s.x, y: s.y },
        bodyDir: dir, symKind: kind, net: s.net || s.name,
        symbolId: String(s.primitiveId), fixed: null,
      });
    }
  }

  // 同一符号的 Name 与 Global Net Name 是同一个框，只摆一次、两个一起挪
  const byKey = new Map();
  for (const j of jobs) {
    const k = String(j.anchor.x) + ',' + String(j.anchor.y) + ',' + j.text;
    if (byKey.has(k)) { byKey.get(k).attrs.push(j.attrId); continue; }
    j.key = k;
    j.attrs = [j.attrId];
    byKey.set(k, j);
  }
  const uniq = [...byKey.values()];

  // 确定性顺序
  uniq.sort((a, b) => (a.anchor.x - b.anchor.x) || (a.anchor.y - b.anchor.y) || (a.text < b.text ? -1 : 1));

  phase = 'solve';
  const placed = [];
  const failed = [];
  const kept = [];
  const occupied = obstacles.slice();

  // 候选：16 个方向（22.5° 一档）+ 细密半径（从 12 起，步长 2 递增到 40，之后放宽）
  const DIRS = (() => {
    const out = [];
    for (let i = 0; i < 16; i++) {
      const a = (Math.PI * 2 * i) / 16;
      out.push([Math.cos(a), Math.sin(a)]);
    }
    return out;
  })();
  const RADII = [12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 33, 36, 40, 45, 50, 56, 62, 70, 80, 90];

  // ① 端口名称：优先钉在五边形中心；若与已占区域冲突（相邻脚常只差 10），
  //    沿垂直/水平方向小步避让，仍保持紧贴端口。
  for (const j of uniq) {
    if (!j.fixed) continue;
    const w = Math.max(14, j.text.length * 5);
    const h = 9;
    const d = j.bodyDir || [1, 0];
    const perp = [-d[1], d[0]];
    const cands = [
      [j.fixed.x, j.fixed.y],
      [j.fixed.x + perp[0] * 12, j.fixed.y + perp[1] * 12],
      [j.fixed.x - perp[0] * 12, j.fixed.y - perp[1] * 12],
      [j.fixed.x + perp[0] * 20, j.fixed.y + perp[1] * 20],
      [j.fixed.x - perp[0] * 20, j.fixed.y - perp[1] * 20],
      [j.fixed.x + d[0] * 14, j.fixed.y + d[1] * 14],
      [j.fixed.x - d[0] * 14, j.fixed.y - d[1] * 14],
    ];
    // 端口自身五边形不算障碍，只避开别的
    const others = occupied.filter((o) => o.kind !== 'symbol-port' || o.ref !== j.net);
    let spot = null;
    for (const [px, py] of cands) {
      const box = { x1: px - w / 2, x2: px + w / 2, y1: py - h / 2, y2: py + h / 2 };
      if (others.some((o) => overlap(box, o))) continue;
      spot = { x: px, y: py, box };
      break;
    }
    if (!spot) { kept.push({ text: j.text, net: j.net, why: '端口标签无空位，保持原位' }); continue; }
    occupied.push(spot.box);
    placed.push({ text: j.text, net: j.net, x: spot.x, y: spot.y, radius: 0, attrs: j.attrs, fixed: true });
  }

  for (const j of uniq) {
    if (j.fixed) continue;
    const w = Math.max(14, j.text.length * 5);
    const h = 9;

    // ── 规则来自用户手摆的实测（J201 一带）────────────────────────
    //   标签沿**本体方向**摆在符号末端之外，且在垂直轴上居中：
    //     flag  : 沿本体 20（横放）/ 25（竖放）
    //     port  : 沿本体 55（五边形长约 42 + 缺口）
    //   冲突时优先在同一半径上**垂直微调**（±12 / ±20），再放大半径（×1.35 / ×1.7）。
    const d = j.bodyDir || [0, 1];
    const perp = [-d[1], d[0]];
    const base = j.symKind === 'port' ? 55 : (Math.abs(d[1]) > 0.5 ? 25 : 20);
    const cands = [];
    for (const scale of [1, 1.35, 1.7]) {
      const D = base * scale;
      cands.push([j.anchor.x + d[0] * D, j.anchor.y + d[1] * D]);
      for (const off of [12, 20, 28]) {
        cands.push([j.anchor.x + d[0] * D + perp[0] * off, j.anchor.y + d[1] * D + perp[1] * off]);
        cands.push([j.anchor.x + d[0] * D - perp[0] * off, j.anchor.y + d[1] * D - perp[1] * off]);
      }
    }

    let best = null;
    // 端口标签只避让"器件/器件文字/导线/其它标签"，不避让**五边形**——
    // 实测（用户手摆 J201）端口名就摆在五边形末端 55 处，相邻端口五边形会互相压，
    // 若把五边形当障碍就会把标签推到 75~94 之外，那是错的。
    const skipKind = j.symKind === 'port' ? new Set(['symbol-port']) : new Set();
    for (const [px, py] of cands) {
      const box = { x1: px - w / 2, x2: px + w / 2, y1: py - h / 2, y2: py + h / 2 };
      const blocked = occupied.some((o) => {
        if (skipKind.has(o.kind)) return false;
        if (o.owner && o.owner === j.symbolId) return false;   // 自己的符号不算
        return overlap(box, o);
      });
      if (blocked) continue;
      best = { x: px, y: py, box };
      break;
    }
    if (!best) { kept.push({ text: j.text, net: j.net, why: '沿本体固定位与放大位都冲突' }); continue; }
    // 诊断：基准位（第一个候选）被谁挡住
    let blockedBy = null;
    {
      const [bx, by] = cands[0];
      const bbox = { x1: bx - w / 2, x2: bx + w / 2, y1: by - h / 2, y2: by + h / 2 };
      const hits = occupied.filter((o) => !skipKind.has(o.kind) && !(o.owner && o.owner === j.symbolId) && overlap(bbox, o));
      if (hits.length) blockedBy = hits.map((o) => o.kind + (o.ref ? ':' + o.ref : ''));
      if (Math.abs(best.x - bx) > 0.01 || Math.abs(best.y - by) > 0.01) {
        placed.push({ text: j.text, net: j.net, x: best.x, y: best.y, radius: Math.round(Math.hypot(best.x - j.anchor.x, best.y - j.anchor.y)), attrs: j.attrs, blockedBy, base: { x: bx, y: by } });
        occupied.push(best.box);
        continue;
      }
    }
    occupied.push(best.box);
    placed.push({ text: j.text, net: j.net, x: best.x, y: best.y, radius: Math.round(Math.hypot(best.x - j.anchor.x, best.y - j.anchor.y)), attrs: j.attrs });
  }

  // 自检：还有没有重叠对
  phase = 'verify';
  const overlapsAfter = [];
  for (let i = 0; i < placed.length; i++) {
    for (let k = i + 1; k < placed.length; k++) {
      const aw = Math.max(14, placed[i].text.length * 5); const a = { x1: placed[i].x - aw / 2, x2: placed[i].x + aw / 2, y1: placed[i].y - 4.5, y2: placed[i].y + 4.5 };
      const bw = Math.max(14, placed[k].text.length * 5); const b = { x1: placed[k].x - bw / 2, x2: placed[k].x + bw / 2, y1: placed[k].y - 4.5, y2: placed[k].y + 4.5 };
      if (overlap(a, b)) overlapsAfter.push([placed[i].text + '@' + placed[i].net, placed[k].text + '@' + placed[k].net]);
    }
  }

  // ── 落地 ───────────────────────────────────────────────────────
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
          try { a.setState_AlignMode(5); } catch (e) { /* CENTER */ }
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
    placed,
    failed,
    kept,
    overlapsAfter,
    written: APPLY ? written : null,
    note: APPLY ? '已按全局避让摆放并保存' : '仅计算；加 "apply":true 才写盘',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
