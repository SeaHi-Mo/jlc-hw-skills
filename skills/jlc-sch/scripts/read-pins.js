/**
 * jlc-sch / read-pins.js
 *
 * **只读**：导出某个器件的引脚清单（脚号 / 脚名 / 所在边 / 电气类型 / 长度 / NC / 本体框）。
 *
 * 关键事实（实测客户端 4.1.126）：**库内器件的电气类型大多是 `Undefined`**，
 * 真正有用的"功能"信息只写在**引脚名**里（如 `PA13/SWDIO`、`PC13/TAMPER-RTC`、`VIN`）。
 * 所以本脚本除了原样输出，还会从名字里拆别名并猜一个角色，供评审/建符号用。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/read-pins.js \
 *     --args '{"pageName":"主控","device":"U201"}' --timeout 90000
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const DEVICE = args.device ? String(args.device).trim() : '';

let phase = 'init';

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

// 名字 → 角色（只做粗分类，最终以 datasheet 为准）
function guessRole(name) {
  const n = String(name || '').toUpperCase();
  if (/^(VSS|GND|AGND|PGND|EP|EXPOSED)/.test(n)) return 'ground';
  if (/^(VOUT|VOUT[A-Z]?|VO|OUT|OUTP|OUTN|OUTH|OUTL)\b/.test(n) || /^(OUT|VOUT)/.test(n)) return 'out';
  if (/^(VDD|VDDA|VBAT|VCC|VIN|VBUS|VREF|AVDD|DVDD|VDDIO)/.test(n)) return 'power';
  if (/^(CE|EN|ENABLE|SHDN|STBY|ON)\b/.test(n) || /^(CE|EN)/.test(n)) return 'enable';
  if (/^(PA|PB|PC|PD|PE|PF|PG|PH)\d/.test(n)) return 'gpio';
  if (/SWDIO|SWCLK|SWIM|JTAG|TCK|TMS|TDI|TDO/.test(n)) return 'debug';
  if (/^(DP|DN|D\+|D-|CC\d|SBU\d|TX|RX)/.test(n)) return 'usb_or_comm';
  if (/^(OSC|XTAL|HSE|LSE)/.test(n)) return 'clock';
  if (/^(NRST|RESET|RST)/.test(n)) return 'reset';
  if (/^(BOOT)/.test(n)) return 'boot';
  if (/^(ADC|DAC)/.test(n)) return 'analog';
  if (/^(NC|DNC)/.test(n)) return 'nc';
  return 'other';
}

try {
  if (!DEVICE) throw new Error('MISSING_ARG —— 需要 device（位号，如 U201）');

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
  const dev = comps.find((c) => c.componentType === 'part' && String(c.designator) === DEVICE);
  if (!dev) throw new Error('本页找不到器件「' + DEVICE + '」');

  const geo = await eda.sch_SourcePin.getGeometry({
    projectId: proj.uuid, schematicName: sch.name, pageName: page.name, primitiveId: dev.primitiveId,
  });
  if (!geo || !geo.ok) throw new Error('取不到引脚几何：' + JSON.stringify((geo && geo.error) || null));
  const pins = geo.value || [];

  // 与 getAllPinsByPrimitiveId 合并（那边有 noConnected / pinType）
  let primPins = [];
  try { primPins = (await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(dev.primitiveId)) || []; } catch (e) { primPins = []; }
  const ncSet = new Set(primPins.filter((p) => p.noConnected).map((p) => String(p.pinNumber)));

  const rows = pins.map((p) => ({
    number: p.pinNumber,
    name: p.pinName,
    aliases: String(p.pinName || '').split('/').map((s) => s.trim()).filter(Boolean),
    side: p.side,
    direction: p.direction,
    length: p.length,
    noConnected: ncSet.has(String(p.pinNumber)),
    role: guessRole(p.pinName),
    at: { x: p.x, y: p.y },
  }));

  const byRole = {}, byDir = {};
  for (const r of rows) { byRole[r.role] = (byRole[r.role] || 0) + 1; byDir[r.direction] = (byDir[r.direction] || 0) + 1; }

  return {
    ok: true,
    editorVersion,
    page: page.name,
    device: { designator: DEVICE, mpn: dev.manufacturerId, lcsc: dev.supplierId, at: { x: dev.x, y: dev.y } },
    bodyBBox: rows.length ? pins[0].bodyBBox : null,
    counts: { pins: rows.length, byRole, byDirection: byDir },
    pins: rows,
    note: byDir.Undefined === rows.length
      ? '该器件所有引脚的电气类型都是 Undefined —— 功能只能从引脚名解析（见 aliases/role），不要指望 direction'
      : '部分引脚有电气类型；仍建议以 datasheet 为准',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
