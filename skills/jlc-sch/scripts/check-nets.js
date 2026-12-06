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
    summary: {
      invisible: invisible.length,
      noDirection: noDirection.length,
      ported: nets.filter((n) => n.carrier === 'port').length,
      verdict: (invisible.length === 0 && noDirection.length === 0)
        ? '所有命名网络都有可见且有方向的符号'
        : '有网络缺可见符号或缺方向，按清单逐个补',
    },
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
