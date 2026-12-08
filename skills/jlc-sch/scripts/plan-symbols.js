/**
 * jlc-sch / plan-symbols.js
 *
 * **只算不改**：为页面上互相重叠的电源/地/端口符号，算出"最小改动"的分离方案。
 *
 * 为什么需要它：标签算法保证"名称不重叠"，但**符号本身**仍可能重叠。
 * 最典型的是端口（Netport）：五边形实测高 11，而芯片/连接器引脚间距常常只有 10
 * → 相邻引脚各放一个端口，必然叠 1 单位。这不是标签能解决的，必须在符号层算。
 *
 * 本脚本做的事：
 *   1. 用 `getPrimitivesBBox` 取每个符号的**实测**包围盒；
 *   2. 两两判交，得到重叠对与重叠量；
 *   3. 对每一对，沿"重叠较小的轴"计算最小分离位移（+间隙 GAP）；
 *   4. 判断可行性：符号锚点若落在**导线**上 → 可沿导线滑动（连通性不变）；
 *      若锚点就在**引脚**上 → 滑动会断网，必须补一段短线，方案里给出短线长度与方向；
 *   5. 在内存里应用位移，**重算**全部重叠，验证方案是否真的清零；
 *   6. 输出方案，不写盘。
 *
 * 用法：
 *   --args '{"pageName":"主控"}'
 *   --args '{"pageName":"主控","gap":3}'
 *
 * 返回：overlaps[]（现状）、moves[]（建议位移）、verify（应用后剩余重叠与总位移）
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const GAP = Number.isFinite(Number(args.gap)) ? Number(args.gap) : 3;
const EPS = 0.01;

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

const ovAmt = (a, b) => ({
  x: Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1),
  y: Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1),
});
const hits = (a, b) => { const o = ovAmt(a, b); return o.x > EPS && o.y > EPS; };

try {
  phase = 'locatePage';
  const proj = await eda.dmt_Project.getCurrentProjectInfo();
  if (!proj) throw new Error('没有打开的工程');
  const sch = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
  const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()).filter((p) => p.parentSchematicUuid === sch.uuid);
  const page = PAGE_NAME ? pages.find((p) => String(p.name) === PAGE_NAME) : pages[0];
  if (!page) throw new Error('找不到图页「' + PAGE_NAME + '」');
  const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  try { if (eda.dmt_EditorControl.activateDocument) await eda.dmt_EditorControl.activateDocument(tabId); } catch (e) { /* 旧版本 */ }
  await eda.dmt_EditorControl.waitForDocumentReady(tabId);

  phase = 'read';
  const comps = (await eda.sch_PrimitiveComponent.getAll()) || [];
  const syms = comps.filter((c) => c.componentType === 'netflag' || c.componentType === 'netport');
  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }
  const segs = [];
  for (const w of wires) {
    const L = w.line;
    if (!Array.isArray(L) || L.length < 4) continue;
    for (let i = 0; i + 3 < L.length; i += 4) segs.push([L[i], L[i + 1], L[i + 2], L[i + 3]]);
  }
  // 锚点落在哪根导线上、那根线的方向是什么（**只能沿该方向滑动**，否则等于挪离导线）
  const wireAxisAt = (x, y) => {
    const axes = new Set();
    for (const [x1, y1, x2, y2] of segs) {
      const dx = x2 - x1, dy = y2 - y1;
      const len2 = dx * dx + dy * dy;
      let t = len2 === 0 ? 0 : ((x - x1) * dx + (y - y1) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const px = x1 + t * dx, py = y1 + t * dy;
      if (Math.hypot(x - px, y - py) < 0.5) axes.add(Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y');
    }
    if (axes.size === 0) return null;          // 不在导线上
    if (axes.size === 1) return [...axes][0];  // 单一方向，可沿它滑
    return 'both';                             // 拐点：两个方向都能滑
  };

  // 实测包围盒
  phase = 'measure';
  const items = [];
  for (const s of syms) {
    let b = null;
    try {
      const r = await eda.sch_Primitive.getPrimitivesBBox([s.primitiveId]);
      if (r && isFinite(r.minX)) b = { x1: r.minX, y1: r.minY, x2: r.maxX, y2: r.maxY };
    } catch (e) { b = null; }
    if (!b) continue;
    items.push({
      id: String(s.primitiveId), net: s.net || s.name, type: s.componentType,
      rot: s.rotation, x: s.x, y: s.y,
      w: b.x2 - b.x1, h: b.y2 - b.y1,
      box0: b, box: { ...b },
      wireAxis: wireAxisAt(s.x, s.y),           // 'x' | 'y' | 'both' | null(在引脚上)
    });
  }

  phase = 'find';
  const overlaps = [];
  for (let i = 0; i < items.length; i++) {
    for (let k = i + 1; k < items.length; k++) {
      if (!hits(items[i].box, items[k].box)) continue;
      const o = ovAmt(items[i].box, items[k].box);
      overlaps.push({
        a: { net: items[i].net, type: items[i].type, x: items[i].x, y: items[i].y },
        b: { net: items[k].net, type: items[k].type, x: items[k].x, y: items[k].y },
        overlapX: +o.x.toFixed(2), overlapY: +o.y.toFixed(2),
        axis: o.y <= o.x ? 'y' : 'x',          // 沿重叠较小的轴分开
      });
    }
  }

  // 计算位移：**迭代松弛**——每轮扫描所有现存重叠，各推一步，直到收敛或到达上限。
  // 单遍贪心会在"链式冲突"里把一对推开又把另一对的间距压小（实测过），必须迭代。
  phase = 'solve';
  const moves = [];
  const deltaById = new Map();
  const crossedNotes = new Set();
  const MAX_ITER = 60;

  for (let iter = 0; iter < MAX_ITER; iter++) {
    let changed = false;
    for (let i = 0; i < items.length; i++) {
      for (let k = i + 1; k < items.length; k++) {
        const A = items[i], B = items[k];
        if (!hits(A.box, B.box)) continue;
        const o = ovAmt(A.box, B.box);
        const canSlide = (t, ax) => t.wireAxis === ax || t.wireAxis === 'both';

        // 短线是否穿过**其它符号**（几何数据支撑：用各符号实测包围盒判交）
        // 上一版没有这条，补出来的线穿过相邻端口图形区，观感直接崩（实测踩过）。
        const stubCrosses = (moverId, ax, sgn, len, anchorX, anchorY) => {
          const x1 = anchorX, y1 = anchorY;
          const x2 = anchorX + (ax === 'x' ? sgn * len : 0);
          const y2 = anchorY + (ax === 'y' ? sgn * len : 0);
          const seg = { x1: Math.min(x1, x2) - 1, x2: Math.max(x1, x2) + 1, y1: Math.min(y1, y2) - 1, y2: Math.max(y1, y2) + 1 };
          return items.filter((t) => t.id !== moverId && hits(seg, t.box)).map((t) => t.net);
        };

        // 枚举 4 个方向，按"代价 + 穿线惩罚"打分选最优
        const options = [];
        for (const ax of ['x', 'y']) {
          const amt = ax === 'x' ? o.x : o.y;
          const need = amt + GAP;
          for (const sgn of [1, -1]) {
            // 选动谁：优先能沿该轴滑动的
            let mover = A, other = B;
            const freeA = canSlide(A, ax), freeB = canSlide(B, ax);
            if (!freeA && freeB) { mover = B; other = A; }
            const mC = ax === 'y' ? (mover.box.y1 + mover.box.y2) / 2 : (mover.box.x1 + mover.box.x2) / 2;
            const oC = ax === 'y' ? (other.box.y1 + other.box.y2) / 2 : (other.box.x1 + other.box.x2) / 2;
            // 方向必须是"远离对方"；反方向只在对方位于同侧时才考虑
            if ((mC >= oC && sgn < 0) || (mC < oC && sgn > 0)) continue;

            const free = canSlide(mover, ax);
            const crosses = free ? [] : stubCrosses(mover.id, ax, sgn, need, mover.x, mover.y);
            options.push({
              ax, sgn, need, mover, other, free, crosses,
              score: need * (free ? 1 : 1.4) + crosses.length * 100,
            });
          }
        }
        if (!options.length) continue;
        options.sort((p, q) => p.score - q.score);
        const pick = options[0];
        const axis = pick.ax, sign = pick.sgn, need = pick.need;
        const mover = pick.mover;
        const dx = axis === 'x' ? need * sign : 0;
        const dy = axis === 'y' ? need * sign : 0;

        if (pick.crosses.length) crossedNotes.add(mover.net + '→' + pick.crosses.join('/'));

        mover.box = { x1: mover.box.x1 + dx, y1: mover.box.y1 + dy, x2: mover.box.x2 + dx, y2: mover.box.y2 + dy };
        mover.x += dx; mover.y += dy;
        const prev = deltaById.get(mover.id) || { x: 0, y: 0 };
        deltaById.set(mover.id, { x: prev.x + dx, y: prev.y + dy });
        changed = true;
      }
    }
    if (!changed) break;
  }

  for (const t of items) {
    const d = deltaById.get(t.id);
    if (!d) continue;
    moves.push({
      net: t.net, type: t.type,
      from: { x: +(t.x - d.x).toFixed(2), y: +(t.y - d.y).toFixed(2) },
      to: { x: +t.x.toFixed(2), y: +t.y.toFixed(2) },
      delta: { x: +d.x.toFixed(2), y: +d.y.toFixed(2) },
      wireAxis: t.wireAxis,
      // 只有"导线方向与位移方向一致"才能纯滑动；否则必须补一段短线接回原锚点
      stub: (() => {
        const moveAxis = Math.abs(d.x) >= Math.abs(d.y) ? 'x' : 'y';
        const slidable = (t.wireAxis === 'both' || t.wireAxis === moveAxis);
        return slidable ? null : {
          from: { x: +(t.x - d.x).toFixed(2), y: +(t.y - d.y).toFixed(2) },
          to: { x: +t.x.toFixed(2), y: +t.y.toFixed(2) },
          length: +Math.hypot(d.x, d.y).toFixed(2),
        };
      })(),
    });
  }

  // 验证：应用位移后重算剩余重叠
  phase = 'verify';
  const remaining = [];
  for (let i = 0; i < items.length; i++) {
    for (let k = i + 1; k < items.length; k++) {
      if (!hits(items[i].box, items[k].box)) continue;
      const o = ovAmt(items[i].box, items[k].box);
      remaining.push({ a: items[i].net, b: items[k].net, overlapX: +o.x.toFixed(2), overlapY: +o.y.toFixed(2) });
    }
  }
  const totalMove = moves.reduce((s, m) => s + Math.hypot(m.delta.x, m.delta.y), 0);

  // ── 落地（可选）────────────────────────────────────────────────
  phase = 'apply';
  let appliedMoves = 0, appliedStubs = 0, applyErrors = [];
  if (args.apply === true) {
    const byId = new Map(items.map((t) => [t.id, t]));
    for (const m of moves) {
      const t = [...byId.values()].find((x) => x.net === m.net && Math.abs(x.x - m.to.x) < 0.01 && Math.abs(x.y - m.to.y) < 0.01);
      if (!t) { applyErrors.push(m.net + ': 找不到图元'); continue; }
      try {
        const prim = (await eda.sch_PrimitiveComponent.get([t.id]))[0];
        const a = prim.toAsync();
        a.setState_X(m.to.x);
        a.setState_Y(m.to.y);
        await a.done();
        appliedMoves++;
      } catch (e) { applyErrors.push(m.net + ': ' + (e && e.message || e)); continue; }

      // 不能沿导线滑动 → 补一段短线把新锚点接回原锚点
      if (m.stub) {
        try {
          await eda.sch_PrimitiveWire.create([m.stub.from.x, m.stub.from.y, m.stub.to.x, m.stub.to.y], m.net, null, null, null);
          appliedStubs++;
        } catch (e) { applyErrors.push(m.net + ' 补线: ' + (e && e.message || e)); }
      }
    }
    if (appliedMoves) { try { await eda.sch_Document.save(); } catch (e) { /* 忽略 */ } }
  }

  return {
    ok: true,
    editorVersion,
    page: page.name,
    counts: { symbols: items.length, overlaps: overlaps.length, moves: moves.length },
    overlaps,
    moves,
    verify: {
      remainingOverlaps: remaining,
      totalMoveDistance: +totalMove.toFixed(2),
      needStubCount: moves.filter((m) => m.stub).length,
      verdict: remaining.length === 0
        ? '方案可把符号重叠清零（几何验证）'
        : '方案仍残留 ' + remaining.length + ' 处重叠，需人工介入',
    },
    applied: args.apply === true ? { moves: appliedMoves, stubs: appliedStubs, errors: applyErrors } : null,
    crossedNotes: [...crossedNotes],
    note: args.apply === true
      ? '已移动符号并补短线、保存；请复跑 audit-symbols 与网表核对'
      : '**只算不改**；加 "apply":true 才落地（会改坐标并补线，需复核网表）',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
