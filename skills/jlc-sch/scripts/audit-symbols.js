/**
 * jlc-sch / audit-symbols.js
 *
 * **只读**：用几何与角度表审计已放置的电源/地/端口符号——不靠图片识别。
 *
 * 对每个符号回答四件事：
 *   1. 它最近的目标引脚是哪个（用器件 bodyBBox + 引脚 side 判定）
 *   2. 期望角度是多少（按侧向 + 符号类型查表），实际角度对不对
 *   3. 锚点是否落在引脚上（或贴近，默认 ≤20）
 *   4. 符号本体是否压到别的器件（用 PAD 估算本体矩形与各器件 bodyBBox 判交）
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/audit-symbols.js \
 *     --args '{"pageName":"主控"}' --timeout 120000
 *
 * 返回：
 *   symbols[]   每个符号：nearest 引脚、side、期望角度、实际角度、ok 与失败原因
 *   summary     通过/失败计数与分类（角度错、未对齐、太远、压器件）
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const NEAR = Number.isFinite(Number(args.near)) ? Number(args.near) : 20;
const PAD = Number.isFinite(Number(args.pad)) ? Number(args.pad) : 8;

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

// 连接点朝向 → rotation（上表按引脚侧写，这里按"连接点朝向"写，两者等价）
const ANGLE_BY_CONN = {
  power: { right: 90, left: 270, bottom: 0, top: 180 },
  ground: { right: 270, left: 90, bottom: 180, top: 0 },
  port: { right: 180, left: 0, bottom: 90, top: 270 },
};
// 本体方向（与连接点相反，用于估算本体矩形）
const DIR = {
  power: { 0: [0, 1], 90: [-1, 0], 180: [0, -1], 270: [1, 0] },    // 0 连接向下→本体上
  ground: { 0: [0, -1], 90: [1, 0], 180: [0, 1], 270: [-1, 0] },   // 0 连接向上→本体下
  port: { 0: [1, 0], 90: [0, -1], 180: [-1, 0], 270: [0, 1] },     // 0 连接向左→标签右
};
const dirName = (dx, dy) => (Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'top' : 'bottom'));
const opposite = (d) => ({ top: 'bottom', bottom: 'top', left: 'right', right: 'left' }[d]);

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

  phase = 'readGeometry';
  const comps = (await eda.sch_PrimitiveComponent.getAll()) || [];
  const parts = comps.filter((c) => c.componentType === 'part');
  const syms = comps.filter((c) => c.componentType === 'netflag' || c.componentType === 'netport');

  // 每个器件的引脚（含 side）与本体框
  const devices = [];
  for (const d of parts) {
    let pins = [], body = null;
    try {
      const g = await eda.sch_SourcePin.getGeometry({ projectId: proj.uuid, schematicName: sch.name, pageName: page.name, primitiveId: d.primitiveId });
      if (g && g.ok) { pins = g.value || []; body = pins.length && pins[0].bodyBBox ? pins[0].bodyBBox : null; }
    } catch (e) { /* 取不到就跳过 */ }
    devices.push({ designator: d.designator, pins, body });
  }

  // 导线端点（用于识别"符号挂在导线端点"的情况）
  phase = 'readWires';
  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }
  const segs = [];
  for (const w of wires) {
    const L = w.line;
    if (!Array.isArray(L) || L.length < 4) continue;
    for (let i = 0; i + 3 < L.length; i += 4) segs.push([L[i], L[i + 1], L[i + 2], L[i + 3]]);
  }

  phase = 'judge';
  const symbols = syms.map((s) => {
    const kind = s.componentType === 'netport' ? 'port' : (String((s.component && s.component.name) || '').toLowerCase().indexOf('ground') >= 0 ? 'ground' : 'power');
    const px = num(s.x), py = num(s.y), rot = num(s.rotation);

    // A. 最近引脚
    let bestPin = null;
    for (const d of devices) {
      for (const pin of d.pins) {
        const dx = Math.abs(pin.x - px), dy = Math.abs(pin.y - py);
        const dist = dx + dy;
        if (!bestPin || dist < bestPin.dist) bestPin = { d: d.designator, pin: pin.pinName, side: pin.side, x: pin.x, y: pin.y, dx, dy, dist };
      }
    }
    // B. 贴着锚点的导线端点（它是"回路回哪里"的另一个来源）
    let bestWire = null;
    for (const sg of segs) {
      for (const [ex, ey, ox, oy] of [[sg[0], sg[1], sg[2], sg[3]], [sg[2], sg[3], sg[0], sg[1]]]) {
        const d = Math.abs(ex - px) + Math.abs(ey - py);
        if (d < 0.6) {
          const dx = ox - px, dy = oy - py;
          const dist = Math.abs(dx) + Math.abs(dy);
          if (!bestWire || dist < bestWire.dist) bestWire = { dx, dy, dist };
        }
      }
      // 符号停在**线段中段**（不只在端点）也要能判：这是常有的情形
      {
        const [x1, y1, x2, y2] = sg;
        const vx = x2 - x1, vy = y2 - y1;
        const len2 = vx * vx + vy * vy;
        if (len2 > 0) {
          let t = ((px - x1) * vx + (py - y1) * vy) / len2;
          t = Math.max(0, Math.min(1, t));
          const qx = x1 + t * vx, qy = y1 + t * vy;
          if (Math.hypot(px - qx, py - qy) < 0.6 && t > 0.02 && t < 0.98) {
            // 连接点必须沿线轴；本体朝**较近的那个端点**（少压线）
            const horizontal = Math.abs(vx) >= Math.abs(vy);
            const dStart = Math.hypot(px - x1, py - y1);
            const dEnd = Math.hypot(px - x2, py - y2);
            const towardStart = dStart <= dEnd;
            const axis = horizontal ? ['left', 'right'] : ['top', 'bottom'];
            const bodyToward = horizontal ? (towardStart ? 'left' : 'right') : (towardStart ? 'top' : 'bottom');
            if (!bestWire || 1 < bestWire.dist) bestWire = { dx: 0, dy: 0, dist: 1, midAxis: axis, midBody: bodyToward };
          }
        }
      }
    }

    // C. 决定"回到电路"的方向：优先引脚（若贴得很近），否则看导线；两者都没有就判不出来
    let back = null, source = null, midBody = null;
    if (bestPin && (bestPin.dx < 0.6 || bestPin.dy < 0.6) && bestPin.dist <= NEAR) {
      back = bestPin.side; source = 'pin';
    } else if (bestWire && bestWire.midAxis) {
      // 线中段：连接点沿线轴即可，本体朝较近端点更整齐
      back = null; source = 'wire-mid'; midBody = bestWire.midBody;
    } else if (bestWire) {
      back = dirName(bestWire.dx, bestWire.dy); source = 'wire';
    } else if (bestPin && bestPin.dist <= NEAR) {
      back = dirName(bestPin.x - px, bestPin.y - py); source = 'pin-near';
    }

    const reasons = [];
    let ok = true;
    if (!back && source !== 'wire-mid') { ok = false; reasons.push('判不出回路方向（既不在引脚附近，也不在导线端点/中段）'); }

    // D. 符号**连接点**必须正对目标连接点 → 连接点方向 = 引脚方向的反向；挂导线时朝导线
    let needConn = back ? (source === 'wire' ? back : opposite(back)) : null;
    if (source === 'wire-mid') { needConn = midBody; }   // 线中段：本体朝较近端点，连接点朝反向
    const expected = (needConn && ANGLE_BY_CONN[kind]) ? ANGLE_BY_CONN[kind][needConn] : null;
    if (needConn && (expected === null || expected === undefined)) { ok = false; reasons.push('无法判定期望角度（kind=' + kind + ' 连接点应朝 ' + needConn + '）'); }
    else if (needConn && rot !== expected) {
      ok = false;
      reasons.push('角度 ' + rot + ' ≠ 期望 ' + expected + '（连接点应朝 ' + needConn + '，来源 ' + source + (back ? '/' + back : '') + '）');
    }

    // D. 本体是否压到其它器件
    let overlaps = [];
    const dir = DIR[kind] && DIR[kind][rot];
    if (dir) {
      const r = {
        x1: px + dir[0] * PAD - PAD, y1: py + dir[1] * PAD - PAD,
        x2: px + dir[0] * PAD + PAD, y2: py + dir[1] * PAD + PAD,
      };
      for (const d of devices) {
        if (!d.body) continue;
        // **不跳过自己那颗器件**：本体若朝反方向就会压进芯片本体，这正是要抓的错
        const b = d.body;
        if ((Math.min(r.x2, b.maxX) - Math.max(r.x1, b.minX) > 0) && (Math.min(r.y2, b.maxY) - Math.max(r.y1, b.minY) > 0)) {
          overlaps.push(d.designator);
        }
      }
      if (overlaps.length) { ok = false; reasons.push('本体压到器件 ' + overlaps.join(',')); }
    }

    return {
      type: kind, sym: (s.component && s.component.name) || null, net: s.net || s.name || null,
      x: px, y: py, rot,
      backTo: back, backSource: source,
      nearest: bestPin ? { device: bestPin.d, pin: bestPin.pin, side: bestPin.side, dist: bestPin.dist } : null,
      expectedAngle: expected,
      ok, reasons,
    };
  });

  const failed = symbols.filter((s) => !s.ok);

  // ── 符号互相重叠检查（用实测包围盒）──────────────────────────
  // 相邻引脚只差 10 时，两个端口五边形（高 ~11）会真的压在一起——
  // 这类问题标签算法管不了，必须报出来让人挪符号或改间距。
  phase = 'symbolOverlap';
  const boxes = [];
  for (const s of syms) {
    let b = null;
    try {
      const r = await eda.sch_Primitive.getPrimitivesBBox([s.primitiveId]);
      if (r && isFinite(r.minX) && isFinite(r.maxX)) b = { x1: r.minX, y1: r.minY, x2: r.maxX, y2: r.maxY };
    } catch (e) { b = null; }
    if (b) boxes.push({ sym: s, b, net: s.net || s.name });
  }
  const symbolOverlaps = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let k = i + 1; k < boxes.length; k++) {
      const A = boxes[i].b, B = boxes[k].b;
      const ox = Math.min(A.x2, B.x2) - Math.max(A.x1, B.x1);
      const oy = Math.min(A.y2, B.y2) - Math.max(A.y1, B.y1);
      if (ox > 0.01 && oy > 0.01) {
        symbolOverlaps.push({
          a: { net: boxes[i].net, type: boxes[i].sym.componentType, x: boxes[i].sym.x, y: boxes[i].sym.y, rot: boxes[i].sym.rotation },
          b: { net: boxes[k].net, type: boxes[k].sym.componentType, x: boxes[k].sym.x, y: boxes[k].sym.y, rot: boxes[k].sym.rotation },
          overlapX: +ox.toFixed(2), overlapY: +oy.toFixed(2),
        });
      }
    }
  }
  const byReason = {};
  for (const f of failed) for (const r of f.reasons) { const k = r.split('（')[0]; byReason[k] = (byReason[k] || 0) + 1; }

  return {
    ok: true,
    editorVersion,
    page: page.name,
    counts: { devices: devices.length, symbols: symbols.length },
    symbols,
    failed,
    symbolOverlaps,
    summary: {
      total: symbols.length, passed: symbols.length - failed.length, failed: failed.length,
      byReason,
      symbolOverlaps: symbolOverlaps.length,
      verdict: (failed.length === 0 && symbolOverlaps.length === 0)
        ? '所有符号角度/位置/互相关系都不冲突'
        : (failed.length ? '有符号角度或位置需修，见 failed' : '符号之间有重叠，见 symbolOverlaps'),
    },
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
