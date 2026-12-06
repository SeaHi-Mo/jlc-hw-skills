/**
 * jlc-sch / read-style.js
 *
 * **只读**：把某个原理图图页抽成"风格指纹"，供人工/agent 把绘图规范写回 skill。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/read-style.js \
 *     --args '{"pageName":"电源"}' --timeout 90000
 *   不给 pageName 就取当前打开的图页。
 *
 * 返回（全部是实测到的值，不做推测）：
 *   page     图页名
 *   frame[]  矩形：位置/尺寸/圆角/线宽/线型/填充
 *   texts[]  文本：内容/位置/字号/字体/对齐/加粗
 *   flags[]  电源地符号：类型(Power|Ground|AnalogGround|ProtectGround)/网络名/位置/旋转
 *   labels[] 网络标签：网络名/位置
 *   parts[]  器件：位号/型号/LCSC/位置/旋转
 *   wires    走线数量与总段数
 *   style    归纳出的约定：网格步长、元件间距、符号使用分布、标签/地偏移、命名规律
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';

let phase = 'init';

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const gcd = (a, b) => (b ? gcd(b, a % b) : Math.abs(a));

try {
  phase = 'locatePage';
  const sch = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
  if (!sch) throw new Error('当前没有原理图');
  const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()).filter((p) => p.parentSchematicUuid === sch.uuid);
  if (!pages.length) throw new Error('当前原理图没有图页');
  const page = PAGE_NAME ? (pages.find((p) => String(p.name) === PAGE_NAME) || null) : pages[0];
  if (!page) throw new Error('找不到图页「' + PAGE_NAME + '」，现有：' + pages.map((p) => p.name).join(' / '));
  const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  try { if (eda.dmt_EditorControl.activateDocument) await eda.dmt_EditorControl.activateDocument(tabId); } catch (e) { /* 旧版本没有此接口 */ }
  await eda.dmt_EditorControl.waitForDocumentReady(tabId);

  // ── 图元 ────────────────────────────────────────────────────────
  phase = 'readPrimitives';
  const rects = (await eda.sch_PrimitiveRectangle.getAll()) || [];
  const texts = (await eda.sch_PrimitiveText.getAll()) || [];
  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }
  const comps = ((await eda.sch_PrimitiveComponent.getAll()) || []).filter((c) => c.primitiveType === 'Component');

  const parts = comps.filter((c) => c.componentType === 'part');
  const flags = comps.filter((c) => c.componentType === 'netflag');

  // ── 网络标签（属性型图元）───────────────────────────────────────
  phase = 'readLabels';
  let labels = [];
  try {
    const attrs = (await eda.sch_PrimitiveAttribute.getAll()) || [];
    labels = attrs.filter((a) => a.primitiveType === 'NetLabel' || /NetLabel/i.test(String(a.primitiveType)))
      .map((a) => ({ net: a.net || a.text || a.name || null, x: num(a.x), y: num(a.y) }));
  } catch (e) { labels = []; }

  // ── 坐标集合（用于推网格与间距）─────────────────────────────────
  const xs = [], ys = [];
  const push = (x, y) => { const a = num(x), b = num(y); if (a !== null) xs.push(a); if (b !== null) ys.push(b); };
  for (const r of rects) { push(r.getState_TopLeftX(), r.getState_TopLeftY()); push(r.getState_TopLeftX() + r.getState_Width(), r.getState_TopLeftY() - r.getState_Height()); }
  for (const c of parts) push(c.x, c.y);
  for (const f of flags) push(f.x, f.y);
  for (const l of labels) push(l.x, l.y);
  for (const w of wires) { const line = w.line; if (Array.isArray(line)) for (const s of line) { push(s[0], s[1]); push(s[2], s[3]); } }

  // 网格步长：所有坐标差的 gcd（只取常见小步长）
  let grid = 0;
  const sortedX = [...new Set(xs)].sort((a, b) => a - b);
  for (let i = 1; i < sortedX.length; i++) grid = gcd(Math.round(sortedX[i] - sortedX[i - 1]), grid || Math.round(sortedX[i] - sortedX[i - 1]));
  for (let i = 1; i < sortedX.length; i++) grid = gcd(Math.round(sortedX[i] - sortedX[i - 1]), grid);

  // 器件间距（同一 y 上按 x 排序的最小相邻距离）
  const byRow = {};
  for (const p of parts) { const k = Math.round(p.y); (byRow[k] = byRow[k] || []).push(p.x); }
  const gaps = [];
  for (const k of Object.keys(byRow)) {
    const row = byRow[k].slice().sort((a, b) => a - b);
    for (let i = 1; i < row.length; i++) gaps.push(Math.round(row[i] - row[i - 1]));
  }

  const style = {
    gridStep: grid || null,
    partGaps: gaps,
    flagTypes: flags.reduce((m, f) => { const t = f.component && f.component.name ? f.component.name : 'unknown'; m[t] = (m[t] || 0) + 1; return m; }, {}),
    groundNets: [...new Set(flags.filter((f) => String(f.component && f.component.name || '').toLowerCase().indexOf('ground') >= 0).map((f) => f.net))],
    powerNets: [...new Set(flags.filter((f) => String(f.component && f.component.name || '').toLowerCase().indexOf('ground') < 0).map((f) => f.net))],
    labelNets: [...new Set(labels.map((l) => l.net).filter(Boolean))],
    designatorPattern: parts.map((p) => p.designator),
    frameParams: rects.map((r) => ({
      x: num(r.getState_TopLeftX()), y: num(r.getState_TopLeftY()),
      w: num(r.getState_Width()), h: num(r.getState_Height()),
      corner: num(r.getState_CornerRadius()), lineWidth: num(r.getState_LineWidth()),
      lineType: r.getState_LineType(), fillColor: r.getState_FillColor(),
    })),
    textParams: texts.map((t) => ({
      content: t.getState_Content(), x: num(t.getState_X()), y: num(t.getState_Y()),
      fontSize: num(t.getState_FontSize()), fontName: t.getState_FontName(), align: t.getState_AlignMode(),
      bold: t.getState_Bold(),
    })),
  };

  return {
    ok: true,
    editorVersion,
    page: { name: page.name, uuid: page.uuid },
    counts: { parts: parts.length, flags: flags.length, labels: labels.length, wires: wires.length, rects: rects.length, texts: texts.length },
    parts: parts.map((p) => ({ d: p.designator, mpn: p.manufacturerId || p.name, lcsc: p.supplierId, x: num(p.x), y: num(p.y), rot: num(p.rotation) })),
    flags: flags.map((f) => ({ type: (f.component && f.component.name) || null, net: f.net, x: num(f.x), y: num(f.y), rot: num(f.rotation) })),
    labels,
    texts: style.textParams,
    frame: style.frameParams,
    style,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
