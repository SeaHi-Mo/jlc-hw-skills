/**
 * jlc-sch / check-nets.js
 *
 * **只读**：网络"图面可见性 + 方向"体检。
 *
 * 回答三个问题：
 *   1. 网表里的网络名，图面上有没有**可见承载**（电源/地符号、端口、标签）？
 *   2. 承载它的符号**带不带方向**（Netport 带，NetLabel 不带）？
 *   3. 有没有**只写在导线数据里**（`wire.net`）、图面看不见的网络？
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/check-nets.js \
 *     --args '{"pageName":"主控"}' --timeout 120000
 *
 * 返回：
 *   nets[]       每个网络：名字、脚数、承载类型（power/port/label/wire-only/none）
 *   invisible[]  有名字但图面无可见承载（只靠 wire.net / 网表命名）
 *   noDirection[] 用了 NetLabel 承载的**信号**网络（没有 IN/OUT/BI 语义）
 *   summary      计数
 *
 * 说明：网表是**整张原理图**级的，不是单页；这里按"该页器件参与的网"过滤。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
// 端口"尽量靠近"的判定阈值（单位 0.01 inch），默认 20
const NEAR = Number.isFinite(Number(args.near)) ? Number(args.near) : 20;

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

try {
  phase = 'locatePage';
  const sch = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
  const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()).filter((p) => p.parentSchematicUuid === sch.uuid);
  const page = PAGE_NAME ? pages.find((p) => String(p.name) === PAGE_NAME) : pages[0];
  if (!page) throw new Error('找不到图页「' + PAGE_NAME + '」；现有：' + pages.map((p) => p.name).join(' / '));
  const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  try { if (eda.dmt_EditorControl.activateDocument) await eda.dmt_EditorControl.activateDocument(tabId); } catch (e) { /* 旧版本没有此接口 */ }
  await eda.dmt_EditorControl.waitForDocumentReady(tabId);

  phase = 'readSymbols';
  const comps = (await eda.sch_PrimitiveComponent.getAll()) || [];
  const parts = comps.filter((c) => c.componentType === 'part');
  const flags = comps.filter((c) => c.componentType === 'netflag');
  const ports = comps.filter((c) => c.componentType === 'netport');
  const compIds = new Set(comps.map((c) => c.primitiveId));

  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }
  let attrs = [];
  try { attrs = (await eda.sch_PrimitiveAttribute.getAll()) || []; } catch (e) { attrs = []; }

  // 端口摆放：必须与最近器件引脚**对齐**（同 x 或同 y），且**尽量靠近**（默认 ≤20）
  phase = 'portPlacement';
  const allPins = [];
  for (const p of parts) {
    let pins = [];
    try { pins = (await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(p.primitiveId)) || []; } catch (e) { pins = []; }
    for (const pin of pins) {
      const x = num(pin.x), y = num(pin.y);
      if (x === null || y === null) continue;
      allPins.push({ x, y, d: p.designator || '', pin: pin.pinName || pin.pinNumber });
    }
  }
  const portPlacement = ports.map((po) => {
    const px = num(po.x), py = num(po.y);
    let best = null;
    for (const pin of allPins) {
      const dx = Math.abs(pin.x - px), dy = Math.abs(pin.y - py);
      const dist = dx + dy;
      if (!best || dist < best.dist) best = { ...pin, dx, dy, dist };
    }
    const aligned = !!best && (best.dx < 0.01 || best.dy < 0.01);
    const near = !!best && Math.min(best.dx, best.dy) <= NEAR;
    return {
      net: po.name || po.net || null,
      sym: po.component && po.component.name,
      x: px, y: py, rot: po.rotation,
      nearestPin: best ? { d: best.d, pin: best.pin, x: best.x, y: best.y } : null,
      aligned, near,
      ok: aligned && near,
    };
  });
  const misplaced = portPlacement.filter((p) => !p.ok);

  // 同一器件、同一侧的端口要**成列/成行对齐**且**朝向一致**（实测 J201：两个端口同 x、同 rot、距离 0）
  phase = 'portGroups';
  const byGroup = {};
  for (const pp of portPlacement) {
    if (!pp.nearestPin) continue;
    const dx = pp.x - pp.nearestPin.x, dy = pp.y - pp.nearestPin.y;
    const side = Math.abs(dx) < 0.01 ? (dy > 0 ? '上' : '下')
      : (Math.abs(dy) < 0.01 ? (dx > 0 ? '右' : '左') : '斜');
    const k = pp.nearestPin.d + '|' + side;
    (byGroup[k] = byGroup[k] || []).push({ ...pp, side, dx, dy });
  }
  const portGroups = [];
  const misaligned = [];
  for (const [k, list] of Object.entries(byGroup)) {
    if (list.length < 2) continue;
    const horizontal = (list[0].side === '上' || list[0].side === '下');   // 上下侧 → 应同 x
    const coords = list.map((x) => (horizontal ? x.x : x.y));
    const rots = list.map((x) => x.rot);
    const sameCoord = coords.every((c) => Math.abs(c - coords[0]) < 0.01);
    const sameRot = rots.every((r) => r === rots[0]);
    const g = {
      group: k, count: list.length, alignAxis: horizontal ? 'x' : 'y',
      coords, rots, sameCoord, sameRot,
      nets: list.map((x) => x.net),
      ok: sameCoord && sameRot,
    };
    portGroups.push(g);
    if (!g.ok) misaligned.push(g);
  }

  // 标签：key === 'Name' 且父图元不是器件/符号/端口
  const labels = attrs
    .filter((a) => String(a.key) === 'Name' && String(a.value || '').trim())
    .filter((a) => !compIds.has(String(a.parentPrimitiveId)))
    .map((a) => ({ net: String(a.value).trim(), x: num(a.x), y: num(a.y) }));

  // 承载表：net → 类型集合
  const carriers = {};
  const addCarrier = (net, type, extra) => {
    if (!net) return;
    const k = String(net).trim();
    (carriers[k] = carriers[k] || []).push(Object.assign({ type }, extra || {}));
  };
  for (const f of flags) addCarrier(f.net, 'power', { sym: f.component && f.component.name, rot: f.rotation });
  for (const p of ports) addCarrier(p.name || p.net, 'port', { sym: p.component && p.component.name, rot: p.rotation });
  for (const l of labels) addCarrier(l.net, 'label', { x: l.x, y: l.y });

  // 只写在导线数据里的网络名
  const wireNets = new Set();
  for (const w of wires) { const n = w.net; if (n && String(n).trim()) wireNets.add(String(n).trim()); }

  // 网表
  phase = 'netlist';
  await eda.sch_Document.waitForAllDocsConsistent();
  const file = await eda.sch_ManufactureData.getNetlistFile('n', 'Protel2');
  const text = await file.text();
  const raw = [];
  let cur = null;
  for (const line of String(text).split(/\r?\n/)) {
    const l = line.trim();
    if (l === '(') { cur = { name: null, pins: [] }; continue; }
    if (l === ')') { if (cur) raw.push(cur); cur = null; continue; }
    if (cur) { if (cur.name === null) cur.name = l; else cur.pins.push(l); }
  }

  const ds = new Set(parts.map((p) => p.designator));
  const mine = raw.filter((n) => n.pins.some((pp) => ds.has(String(pp).split('-')[0])));

  phase = 'judge';
  const nets = mine.map((n) => {
    const name = String(n.name || '');
    const isAuto = /^\$/.test(name);
    const cs = carriers[name] || [];
    const types = [...new Set(cs.map((c) => c.type))];
    let carrier = 'none';
    if (types.includes('power')) carrier = 'power';
    else if (types.includes('port')) carrier = 'port';
    else if (types.includes('label')) carrier = 'label';
    else if (wireNets.has(name)) carrier = 'wire-only';
    return {
      name, pins: n.pins.length, isAuto, carrier, carrierCount: cs.length,
      symbolLib: cs.map((c) => c.sym || c.type),   // 符号**库名**（如 Power-5V），不是网络名
      // 自动命名（$1N…）本来就无含义，只要求"被导线连接"，不要求图面符号
      needsSymbol: !isAuto,
    };
  });

  const invisible = nets.filter((n) => n.needsSymbol && (n.carrier === 'none' || n.carrier === 'wire-only'));
  const noDirection = nets.filter((n) => n.needsSymbol && n.carrier === 'label');

  return {
    ok: true,
    editorVersion,
    page: page.name,
    counts: { parts: parts.length, flags: flags.length, ports: ports.length, labels: labels.length, wires: wires.length, nets: nets.length },
    nets: nets.sort((a, b) => b.pins - a.pins),
    invisible,
    noDirection,
    portPlacement,
    misplaced,
    portGroups,
    misaligned,
    summary: {
      invisible: invisible.length,
      noDirection: noDirection.length,
      ported: nets.filter((n) => n.carrier === 'port').length,
      misplaced: misplaced.length,
      misaligned: misaligned.length,
      verdict: (invisible.length === 0 && noDirection.length === 0 && misplaced.length === 0 && misaligned.length === 0)
        ? '所有命名网络都有可见且有方向的符号；端口都已对齐并贴近器件'
        : [
          invisible.length ? '缺可见符号 ' + invisible.length + ' 个' : null,
          noDirection.length ? '缺方向 ' + noDirection.length + ' 个' : null,
          misplaced.length ? '端口未对齐/太远 ' + misplaced.length + ' 个' : null,
          misaligned.length ? '同器件同侧端口未成列/朝向不一 ' + misaligned.length + ' 组' : null,
        ].filter(Boolean).join('；'),
    },
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
