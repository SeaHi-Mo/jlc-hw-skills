/**
 * jlc-sch / check-stubs.js
 *
 * **只读**：查"多余延长线"（悬空线头）。
 *
 * 判据：导线端点如果
 *   - 没有落在任何**引脚 / 电源地符号 / 端口 / 标签**的坐标上，
 *   - 且不与其它导线端点重合（度数 = 1，即 T 接/十字接都不算），
 * 那它就是一根**多余延长线**——接不到任何东西，应该删掉。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/check-stubs.js \
 *     --args '{"pageName":"接口与电源"}' --timeout 120000
 *
 * 返回：
 *   stubs[]     悬空端点：坐标、所属线段、长度（该端到另一端的距离）
 *   zeroLen     零长线段数（[x,y,x,y]，同样该删）
 *   summary     计数与结论
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
// 端点合并容差：取平台自身的连通容差 0.25（比 0.01 更接近编辑器实际判连的尺度）
const TOL = Number.isFinite(Number(args.tol)) ? Number(args.tol) : 0.25;

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const key = (x, y) => Math.round(x / TOL) + ',' + Math.round(y / TOL);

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

  phase = 'read';
  const all = (await eda.sch_PrimitiveComponent.getAll()) || [];
  const parts = all.filter((c) => c.componentType === 'part');
  const flags = all.filter((c) => c.componentType === 'netflag');
  const ports = all.filter((c) => c.componentType === 'netport');
  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }
  let attrs = [];
  try { attrs = (await eda.sch_PrimitiveAttribute.getAll()) || []; } catch (e) { attrs = []; }
  const compIds = new Set(all.map((c) => c.primitiveId));

  // 有效连接点：引脚 + 符号锚点 + 端口锚点 + 标签锚点
  const anchors = new Map();   // key → 描述
  for (const p of parts) {
    let pins = [];
    try { pins = (await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(p.primitiveId)) || []; } catch (e) { pins = []; }
    for (const pin of pins) {
      const x = num(pin.x), y = num(pin.y);
      if (x === null || y === null) continue;
      anchors.set(key(x, y), 'pin:' + (p.designator || '') + '.' + (pin.pinName || pin.pinNumber));
    }
  }
  for (const f of flags) { const x = num(f.x), y = num(f.y); if (x !== null) anchors.set(key(x, y), 'flag:' + (f.net || '')); }
  for (const p of ports) { const x = num(p.x), y = num(p.y); if (x !== null) anchors.set(key(x, y), 'port:' + (p.name || p.net || '')); }
  for (const a of attrs) {
    if (String(a.key) !== 'Name' || !String(a.value || '').trim()) continue;
    if (compIds.has(String(a.parentPrimitiveId))) continue;   // 器件的 Name 属性，不是标签
    const x = num(a.x), y = num(a.y);
    if (x !== null) anchors.set(key(x, y), 'label:' + String(a.value).trim());
  }

  // 线段与端点度数
  // wire.line 是**独立线段四元组** [x1,y1,x2,y2, x1,y1,x2,y2, …]，必须 i+=4。
  // 按 i+=2 会滑动出"不存在的斜线段"，既伪造悬空也漏判（实测 19 根线伪造 5 条斜线）。
  const segs = [];
  let zeroLen = 0;
  for (const w of wires) {
    const line = w.line;
    if (!Array.isArray(line) || line.length < 4) continue;
    for (let i = 0; i + 3 < line.length; i += 4) {
      const x1 = line[i], y1 = line[i + 1], x2 = line[i + 2], y2 = line[i + 3];
      if (x1 === x2 && y1 === y2) { zeroLen++; continue; }
      segs.push({ x1, y1, x2, y2 });
    }
  }

  const degree = new Map();
  const bump = (x, y) => { const k = key(x, y); degree.set(k, (degree.get(k) || 0) + 1); };
  for (const s of segs) { bump(s.x1, s.y1); bump(s.x2, s.y2); }

  phase = 'judge';
  const stubs = [];
  for (const s of segs) {
    for (const [x, y, ox, oy] of [[s.x1, s.y1, s.x2, s.y2], [s.x2, s.y2, s.x1, s.y1]]) {
      const k = key(x, y);
      const deg = degree.get(k) || 0;
      const anchor = anchors.get(k);
      if (deg <= 1 && !anchor) {
        stubs.push({
          x, y,
          otherEnd: { x: ox, y: oy },
          length: Math.abs(ox - x) + Math.abs(oy - y),
          seg: [s.x1, s.y1, s.x2, s.y2],
        });
      }
    }
  }

  // 去重（同一坐标可能被两条独立线段各自判一次）
  const seen = new Set();
  const uniq = [];
  for (const st of stubs) {
    const k = key(st.x, st.y);
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push(st);
  }

  return {
    ok: true,
    editorVersion,
    page: page.name,
    counts: { parts: parts.length, flags: flags.length, ports: ports.length, wires: wires.length, segments: segs.length, anchors: anchors.size },
    stubs: uniq,
    zeroLen,
    summary: {
      stubs: uniq.length,
      zeroLen,
      totalLength: uniq.reduce((a, s) => a + s.length, 0),
      verdict: (uniq.length === 0 && zeroLen === 0)
        ? '没有多余延长线，也没有零长线段'
        : '有悬空线头或零长线段，按清单删掉',
    },
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
