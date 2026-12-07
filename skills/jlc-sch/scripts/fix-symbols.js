/**
 * jlc-sch / fix-symbols.js
 *
 * 按 audit-symbols 的算法修正符号**角度**（默认只算不改）。
 *
 * 刻意**不动坐标**：符号的连接引脚就在锚点上，改角度不影响连通性；
 * 挪位置则可能把锚点移离导线端点、断开网络。要挪位置请人工确认后用 place-symbol.js。
 *
 * 用法：
 *   --args '{"pageName":"主控"}'                      # 只看计划
 *   --args '{"pageName":"主控","apply":true}'          # 真的改
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const APPLY = args.apply === true;
const NEAR = Number.isFinite(Number(args.near)) ? Number(args.near) : 20;

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

// 连接点朝向 → rotation（用户确认：符号连接点必须正对引脚连接点，即连接点方向 = 引脚方向的反向）
const ANGLE_BY_CONN = {
  power: { right: 90, left: 270, bottom: 0, top: 180 },
  ground: { right: 270, left: 90, bottom: 180, top: 0 },
  port: { right: 180, left: 0, bottom: 90, top: 270 },
};
const opposite = (d) => ({ top: 'bottom', bottom: 'top', left: 'right', right: 'left' }[d]);
const dirName = (dx, dy) => (Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'top' : 'bottom'));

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
  const segs = [];
  for (const w of wires) {
    const L = w.line;
    if (!Array.isArray(L) || L.length < 4) continue;
    for (let i = 0; i + 3 < L.length; i += 4) segs.push([L[i], L[i + 1], L[i + 2], L[i + 3]]);
  }

  const devices = [];
  for (const d of parts) {
    let pins = [];
    try {
      const g = await eda.sch_SourcePin.getGeometry({ projectId: proj.uuid, schematicName: sch.name, pageName: page.name, primitiveId: d.primitiveId });
      if (g && g.ok) pins = g.value || [];
    } catch (e) { /* 跳过 */ }
    devices.push({ designator: d.designator, pins });
  }

  phase = 'plan';
  const plan = [];
  for (const s of syms) {
    const kind = s.componentType === 'netport' ? 'port'
      : (String((s.component && s.component.name) || '').toLowerCase().indexOf('ground') >= 0 ? 'ground' : 'power');
    const px = num(s.x), py = num(s.y), rot = num(s.rotation);

    let bestPin = null;
    for (const d of devices) for (const pin of d.pins) {
      const dx = Math.abs(pin.x - px), dy = Math.abs(pin.y - py), dist = dx + dy;
      if (!bestPin || dist < bestPin.dist) bestPin = { d: d.designator, side: pin.side, dx, dy, dist };
    }
    let bestWire = null;
    for (const sg of segs) {
      for (const [ex, ey, ox, oy] of [[sg[0], sg[1], sg[2], sg[3]], [sg[2], sg[3], sg[0], sg[1]]]) {
        if (Math.abs(ex - px) + Math.abs(ey - py) < 0.6) {
          const dist = Math.abs(ox - px) + Math.abs(oy - py);
          if (!bestWire || dist < bestWire.dist) bestWire = { dx: ox - px, dy: oy - py, dist };
        }
      }
    }

    let back = null, source = null;
    if (bestPin && (bestPin.dx < 0.6 || bestPin.dy < 0.6) && bestPin.dist <= NEAR) { back = bestPin.side; source = 'pin'; }
    else if (bestWire) { back = dirName(bestWire.dx, bestWire.dy); source = 'wire'; }
    else if (bestPin && bestPin.dist <= NEAR) { back = dirName(bestPin.dx, bestPin.dy); source = 'pin-near'; }

    if (!back) { plan.push({ net: s.net, skippable: true, reason: '判不出回路方向', x: px, y: py, from: rot, to: null }); continue; }
    // 连接点方向：挂引脚 → 引脚方向的反向；挂导线 → 朝导线
    const needConn = source === 'wire' ? back : opposite(back);
    const expected = (ANGLE_BY_CONN[kind] && ANGLE_BY_CONN[kind][needConn] !== undefined) ? ANGLE_BY_CONN[kind][needConn] : null;
    if (expected === null) { plan.push({ net: s.net, skippable: true, reason: '无角度表项', x: px, y: py, from: rot, to: null }); continue; }

    plan.push({
      id: s.primitiveId, type: kind, net: s.net || s.name || null,
      x: px, y: py, from: rot, to: expected,
      needFix: rot !== expected, source, backTo: back, needConn,
    });
  }

  const todo = plan.filter((p) => p.needFix);

  phase = 'apply';
  let applied = 0, failed = 0, labelFixed = 0;
  if (APPLY) {
    // 本体（符号）方向（与连接点相反），用于给标签定偏移
    const BODY = {
      power: { 0: [0, 1], 90: [-1, 0], 180: [0, -1], 270: [1, 0] },
      ground: { 0: [0, -1], 90: [1, 0], 180: [0, 1], 270: [-1, 0] },
      port: { 0: [1, 0], 90: [0, -1], 180: [-1, 0], 270: [0, 1] },
    };
    for (const t of todo) {
      try {
        const prim = (await eda.sch_PrimitiveComponent.get([t.id]))[0];
        const a = prim.toAsync();
        a.setState_Rotation(t.to);
        await a.done();
        applied++;
      } catch (e) { failed++; }
    }

    // 标签：Name / Global Net Name 是**独立属性图元**，有自己的 rotation 与坐标。
    // 1) rotation 置 0 → 文字水平；2) 在符号四周试候选位，选一个不撞导线/器件本体的。
    const labelTargets = args.allLabels === true ? plan.filter((p) => p.id) : todo;
    for (const t of labelTargets) {
      try {
        const attrs = (await eda.sch_PrimitiveAttribute.getAll()) || [];
        const mine = attrs.filter((x) => String(x.parentPrimitiveId) === String(t.id)
          && (String(x.key) === 'Name' || String(x.key) === 'Global Net Name'));
        if (!mine.length) continue;

        // 标签位置算法：**贴在本体旁边**，不是丢到远处。
        // 1) alignMode 统一 CENTER(5)，让 (x,y) 就是文字中心，位置可预测
        // 2) 候选：沿本体方向 18/24（主位），再垂直两侧 14/20，最后对角
        const bodyDir = (BODY[t.type] && BODY[t.type][t.to]) || [0, 1];
        const perp = [-bodyDir[1], bodyDir[0]];
        const cands = [];
        for (const d of [18, 24]) {
          cands.push([t.x + bodyDir[0] * d, t.y + bodyDir[1] * d]);                 // 本体正前方
          cands.push([t.x + perp[0] * 14, t.y + perp[1] * 14]);                     // 垂直一侧
          cands.push([t.x - perp[0] * 14, t.y - perp[1] * 14]);                     // 垂直另一侧
        }
        cands.push([t.x - bodyDir[0] * 16, t.y - bodyDir[1] * 16]);                 // 连接侧留空

        const textW = Math.max(24, String(mine[0].value || '').length * 9);
        const textH = 14;

        // 符号自身占位：沿本体方向半长 12、横向半厚 7（近似）
        const symBox = {
          x1: Math.min(t.x, t.x + bodyDir[0] * 24) - 7,
          x2: Math.max(t.x, t.x + bodyDir[0] * 24) + 7,
          y1: Math.min(t.y, t.y + bodyDir[1] * 24) - 7,
          y2: Math.max(t.y, t.y + bodyDir[1] * 24) + 7,
        };
        const overlap = (r, b) => (Math.min(r.x2, b.x2) - Math.max(r.x1, b.x1) > 0)
          && (Math.min(r.y2, b.y2) - Math.max(r.y1, b.y1) > 0);

        const boxHit = (px, py) => {
          const r = { x1: px - textW / 2, x2: px + textW / 2, y1: py - textH / 2, y2: py + textH / 2 };
          if (overlap(r, symBox)) return true;                       // ← 不压符号自身
          for (const sg of segs) {
            const [x1, y1, x2, y2] = sg;
            if (Math.max(x1, x2) < r.x1 || Math.min(x1, x2) > r.x2 || Math.max(y1, y2) < r.y1 || Math.min(y1, y2) > r.y2) continue;
            return true;
          }
          for (const d of devices) {
            if (!d.body) continue;
            if (overlap(r, { x1: d.body.minX, x2: d.body.maxX, y1: d.body.minY, y2: d.body.maxY })) return true;
          }
          return false;
        };
        const spot = cands.find(([px, py]) => !boxHit(px, py)) || cands[0];

        for (const at of mine) {
          const ap = (await eda.sch_PrimitiveAttribute.get([at.primitiveId]))[0];
          const aa = ap.toAsync();
          aa.setState_Rotation(0);          // 文字水平
          aa.setState_X(spot[0]);
          aa.setState_Y(spot[1]);
          try { aa.setState_AlignMode(5); } catch (e) { /* CENTER(5)：位置即文字中心，便于预测 */ }
          await aa.done();
          labelFixed++;
        }
      } catch (e) { /* 单个标签失败不致命 */ }
    }

    if (applied) {
      try { await eda.sch_Document.save(); } catch (e) { /* 保存失败不致命 */ }
    }
  }

  return {
    ok: true,
    editorVersion,
    page: page.name,
    counts: { symbols: syms.length, needFix: todo.length },
    plan,
    applied: APPLY ? { applied, failed, labelFixed } : null,
    note: APPLY ? '已旋转符号并把 Name/Global Net Name 标签摆正' : '仅计划；加 "apply":true 才执行（只改角度与标签，不动坐标）',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
