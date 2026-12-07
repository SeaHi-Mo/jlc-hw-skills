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
  let applied = 0, failed = 0;
  if (APPLY) {
    for (const t of todo) {
      try {
        const prim = (await eda.sch_PrimitiveComponent.get([t.id]))[0];
        const a = prim.toAsync();
        a.setState_Rotation(t.to);
        await a.done();
        applied++;
      } catch (e) { failed++; }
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
    applied: APPLY ? { applied, failed } : null,
    note: APPLY ? '已按计划旋转并保存' : '仅计划；加 "apply":true 才执行（只改角度、不动坐标）',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
