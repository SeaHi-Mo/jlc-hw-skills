/**
 * jlc-sch / place-symbol.js
 *
 * 摆放网络符号前，**先算**角度与位置，再决定放不放。
 *
 * 读得到的三样东西（实测客户端 4.1.126）：
 *   1. 器件位置      component.x / y / rotation
 *   2. 占用空间      sch_SourcePin.getGeometry({projectId, schematicName, pageName, primitiveId})
 *                    → value[].bodyBBox { minX, minY, maxX, maxY }（精确本体范围，不是引脚外推）
 *   3. 引脚连接点    value[].x / y / side(left|right|top|bottom) / length / direction
 *
 * 用法（默认**只算不放**）：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/place-symbol.js \
 *     --args '{"device":"U201","pin":"VBAT","kind":"power","net":"3V3"}' --timeout 90000
 *   # 真要放：追加 "apply":true
 *   # 信号端口：kind:"port" + direction:"IN"|"OUT"|"BI"
 *
 * 角度规则（本体朝外，不压器件）：
 *   Power  : left 90 / right 270 / top 0 / bottom 180
 *   Ground : left 270 / right 90 / top 180 / bottom 0
 *   Port   : left 180 / right 0 / top 270 / bottom 90   ← 端口的 0 基准与 flag 不同，按实测反推
 *
 * 位置：锚点先取引脚坐标本身（实测符号引脚永远在锚点上），若该处放不下，
 * 沿"朝外"方向以 5 为步长外移，最多 20，取第一个不与器件/走线冲突的位置。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const DEVICE = args.device ? String(args.device).trim() : '';
const PIN = args.pin ? String(args.pin).trim() : '';
const KIND = String(args.kind || 'power').toLowerCase();     // power | ground | port
const NET = args.net ? String(args.net).trim() : '';
const DIRECTION = args.direction ? String(args.direction).toUpperCase() : 'BI';
const APPLY = args.apply === true;
const PAD = Number.isFinite(Number(args.pad)) ? Number(args.pad) : 8;   // 符号本体近似半径

let phase = 'init';
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

// 实测（客户端 4.1.126）：用符号 Name 属性相对锚点的偏移反推"本体朝哪边"，
// 得 rotation 为**顺时针**：Ground 0=下/90=左/180=上/270=右，Power 0=上/90=右/180=下/270=左，
// Port 0=右/90=下/180=左/270=上。
// 本体必须朝"器件外侧"（远离器件本体），所以角度按引脚所在侧反着选。
// 角度表：**按"符号连接点要朝哪"反推**，不是按本体。
// 规则（用户确认）：符号连接点必须正对目标引脚连接点 → 连接点方向 = 引脚方向的**反向**。
// 引脚在 left → 连接点朝 right。实测这三组值与用户手摆的三处一致：
//   J201 端口(左侧)=180、U201 PA13 端口(右侧)=0、U201 VBAT 电源(左侧)=90。
const ANGLE = {
  power: { left: 90, right: 270, top: 0, bottom: 180 },     // 连接点朝右=90
  ground: { left: 270, right: 90, top: 180, bottom: 0 },
  port: { left: 180, right: 0, top: 270, bottom: 90 },
};
// 本体朝外后的延伸方向（用于估算占地与外移）
const OUT = {
  power: { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] },
  ground: { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] },
  port: { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] },
};

try {
  if (!DEVICE) throw new Error('MISSING_ARG —— 需要 device（位号，如 U201）');
  if (!PIN) throw new Error('MISSING_ARG —— 需要 pin（引脚名或脚号，如 VBAT / 1）');
  if (KIND === 'port' && !NET) throw new Error('MISSING_ARG —— kind=port 时必须给 net');
  if (KIND !== 'port' && KIND !== 'power' && KIND !== 'ground') {
    throw new Error('MISSING_ARG —— kind 只能是 power / ground / port');
  }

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

  // ── 1. 器件与几何 ──────────────────────────────────────────────
  phase = 'readDevice';
  const comps = (await eda.sch_PrimitiveComponent.getAll()) || [];
  const dev = comps.find((c) => c.componentType === 'part' && String(c.designator) === DEVICE);
  if (!dev) throw new Error('本页找不到器件「' + DEVICE + '」');

  const geo = await eda.sch_SourcePin.getGeometry({
    projectId: proj.uuid, schematicName: sch.name, pageName: page.name, primitiveId: dev.primitiveId,
  });
  if (!geo || !geo.ok) throw new Error('取不到引脚几何：' + JSON.stringify((geo && geo.error) || null));
  const pins = geo.value || [];

  phase = 'pickPin';
  const target = pins.find((p) => String(p.pinName) === PIN) || pins.find((p) => String(p.pinNumber) === PIN);
  if (!target) {
    throw new Error('引脚「' + PIN + '」不存在；可用：' + pins.slice(0, 12).map((p) => p.pinName).join(', ') + ' …');
  }

  // ── 2. 算角度 ──────────────────────────────────────────────────
  phase = 'solve';
  const side = String(target.side || '').toLowerCase();
  const angle = (ANGLE[KIND] && ANGLE[KIND][side] !== undefined) ? ANGLE[KIND][side] : null;
  if (angle === null) throw new Error('无法判定引脚侧向（side=' + target.side + '）');

  // ── 2b. 取"库符号几何"，拿到**放置前**的真实尺寸与标签锚点 ──────────
  // lib_Symbol.getGeometry(symbolUuid, 'project') → { fullBBox, bodyBBox, pins, textAnchors }
  // 有了它就不必"先画再量"，间距与标签偏移都能算准（API 文档明说用于写入前布局校验）。
  const symSize = { w: 0, h: 0, nameAnchor: null, source: 'unknown' };
  try {
    const comps0 = (await eda.sch_PrimitiveComponent.getAll()) || [];
    const attrs0 = (await eda.sch_PrimitiveAttribute.getAll()) || [];
    // 找一个同类符号，从它的 Symbol 属性拿到符号 UUID
    const refSym = comps0.find((c) => c.componentType === (KIND === 'port' ? 'netport' : 'netflag')
      && (KIND === 'port'
        ? true
        : (String((c.component && c.component.name) || '').toLowerCase().indexOf(KIND === 'ground' ? 'ground' : 'power') >= 0)));
    if (refSym) {
      const symAttr = attrs0.find((a) => String(a.parentPrimitiveId) === String(refSym.primitiveId) && String(a.key) === 'Symbol');
      if (symAttr) {
        const g = await eda.lib_Symbol.getGeometry(String(symAttr.value), 'project');
        if (g && g.fullBBox) {
          symSize.w = g.fullBBox.maxX - g.fullBBox.minX;
          symSize.h = g.fullBBox.maxY - g.fullBBox.minY;
          symSize.local = { minX: g.fullBBox.minX, minY: g.fullBBox.minY, maxX: g.fullBBox.maxX, maxY: g.fullBBox.maxY };
          const t = (g.textAnchors || []).find((t2) => String(t2.key || t2.name) === 'Name');
          if (t) symSize.nameAnchor = { x: t.x, y: t.y };
          symSize.source = 'lib_Symbol.getGeometry';
        }
      }
    }
  } catch (e) { /* 取不到就退回 0，只影响报告不影响放置 */ }

  // ── 2c. 现有符号实测框（用于间距校验）──────────────────────────
  const occupied = [];
  {
    const comps0 = (await eda.sch_PrimitiveComponent.getAll()) || [];
    for (const c of comps0.filter((x) => x.componentType === 'netflag' || x.componentType === 'netport')) {
      try {
        const b = await eda.sch_Primitive.getPrimitivesBBox([c.primitiveId]);
        if (b && isFinite(b.minX)) occupied.push({ net: c.net || c.name, x1: b.minX, y1: b.minY, x2: b.maxX, y2: b.maxY });
      } catch (e) { /* 跳过 */ }
    }
  }

  // 新符号在本地的框（未旋转）→ 按 rotation 旋转成世界框（以锚点为原点）
  const rectAt = (ax, ay, rot) => {
    if (!symSize.local) return null;
    const L = symSize.local;
    const pts = [[L.minX, L.minY], [L.maxX, L.minY], [L.maxX, L.maxY], [L.minX, L.maxY]];
    const rad = (rot * Math.PI) / 180;
    const cs = Math.cos(rad), sn = Math.sin(rad);
    const xs = pts.map(([x, y]) => x * cs - y * sn);
    const ys = pts.map(([x, y]) => x * sn + y * cs);
    return { x1: ax + Math.min(...xs), x2: ax + Math.max(...xs), y1: ay + Math.min(...ys), y2: ay + Math.max(...ys) };
  };
  const SPACING_GAP = Number.isFinite(Number(args.gap)) ? Number(args.gap) : 3;
  const hitsAny = (r) => occupied.filter((o) => (Math.min(r.x2, o.x2) - Math.max(r.x1, o.x1) > 0) && (Math.min(r.y2, o.y2) - Math.max(r.y1, o.y1) > 0));

  // ── 3. 算位置：先贴引脚，冲突再沿朝外方向外移 ─────────────────
  const bb = target.bodyBBox || null;
  const dir = OUT[KIND][side];

  // 现有器件 bbox（用于冲突判断，只比器件，符号自身不算）
  const obstacles = [];
  for (const c of comps.filter((x) => x.componentType === 'part')) {
    let ps = [];
    try {
      const g2 = await eda.sch_SourcePin.getGeometry({ projectId: proj.uuid, schematicName: sch.name, pageName: page.name, primitiveId: c.primitiveId });
      ps = (g2 && g2.ok && g2.value) ? g2.value : [];
    } catch (e) { ps = []; }
    const bx = ps.length && ps[0].bodyBBox ? ps[0].bodyBBox : null;
    if (bx) obstacles.push({ ref: c.designator, x1: bx.minX, y1: bx.minY, x2: bx.maxX, y2: bx.maxY });
  }
  let wires = [];
  try { wires = (await eda.sch_PrimitiveWire.getAll()) || []; } catch (e) { wires = []; }
  const segs = [];
  for (const w of wires) {
    const L = w.line;
    if (!Array.isArray(L) || L.length < 4) continue;
    for (let i = 0; i + 3 < L.length; i += 4) segs.push([L[i], L[i + 1], L[i + 2], L[i + 3]]);
  }

  const bodyRect = (ax, ay) => ({
    x1: ax + dir[0] * PAD - PAD, y1: ay + dir[1] * PAD - PAD,
    x2: ax + dir[0] * PAD + PAD, y2: ay + dir[1] * PAD + PAD,
  });
  const hitPart = (r) => obstacles.some((o) => (Math.min(r.x2, o.x2) - Math.max(r.x1, o.x1) > 0) && (Math.min(r.y2, o.y2) - Math.max(r.y1, o.y1) > 0));
  // 导线：**终止在锚点上的那根线不算冲突**（它就是这条网络的连接线），只判"穿过本体区域"的线
  const hitWire = (r, ax, ay) => segs.some((s) => {
    const [x1, y1, x2, y2] = s;
    const endsAtAnchor = (Math.abs(x1 - ax) < 0.5 && Math.abs(y1 - ay) < 0.5)
      || (Math.abs(x2 - ax) < 0.5 && Math.abs(y2 - ay) < 0.5);
    if (endsAtAnchor) return false;
    if (Math.max(x1, x2) < r.x1 || Math.min(x1, x2) > r.x2 || Math.max(y1, y2) < r.y1 || Math.min(y1, y2) > r.y2) return false;
    return true;
  });

  const candidates = [];
  // 步长放宽到 40：端口五边形高 11，相邻引脚 10 → 必须错开 ≥14 才不叠，
  // 只搜到 20 会漏掉"需要一个较大错位"的情形。
  for (let step = 0; step <= 40; step += 5) {
    const ax = target.x + dir[0] * step;
    const ay = target.y + dir[1] * step;
    const r = bodyRect(ax, ay);
    // 用**库几何**算真实占位（含旋转），再与现有符号实测框判交——这才是"位置信息支撑"
    const realRect = rectAt(ax, ay, angle);
    const symHits = realRect ? hitsAny(realRect) : [];
    candidates.push({
      offset: step, x: ax, y: ay, rect: r, realRect,
      hitPart: hitPart(r), hitWire: hitWire(r, ax, ay),
      hitSymbol: symHits.map((o) => o.net),
    });
  }
  // 优先级：不压器件/导线/符号 → 只看不压符号 → 兜底第一个
  const chosen = candidates.find((c) => !c.hitPart && !c.hitWire && c.hitSymbol.length === 0)
    || candidates.find((c) => c.hitSymbol.length === 0)
    || candidates[0];

  // ── 4.（可选）真的放下去 ───────────────────────────────────────
  let placed = null;
  if (APPLY) {
    phase = 'place';
    if (KIND === 'port') {
      const c = await eda.sch_PrimitiveComponent.createNetPort(DIRECTION, NET, chosen.x, chosen.y, angle, false);
      placed = { primitiveId: c.primitiveId, type: 'netport', direction: DIRECTION };
    } else {
      const id = KIND === 'power' ? 'Power' : 'Ground';
      const c = await eda.sch_PrimitiveComponent.createNetFlag(id, NET || (KIND === 'ground' ? 'GND' : '3V3'), chosen.x, chosen.y, angle, false);
      placed = { primitiveId: c.primitiveId, type: 'netflag' };
    }
  }

  // 可行性判定：所有候选位置都与现有符号相交 → 这个引脚**放不下**该符号
  const feasible = chosen.hitSymbol.length === 0;
  const hint = feasible ? null
    : ('本引脚放不下：符号实测高 ' + symSize.h + '，同侧最小中心距需 ≥ ' + (symSize.h + SPACING_GAP)
      + '（高 ' + symSize.h + ' + 间隙 ' + SPACING_GAP + '），而该引脚与相邻符号的中心距不足；'
      + '要么改用间距更大的符号/连接器，要么拉开两个网络符号并补短线。');

  return {
    ok: true,
    editorVersion,
    page: page.name,
    device: { designator: DEVICE, x: num(dev.x), y: num(dev.y), rotation: num(dev.rotation) },
    deviceBody: bb,
    pin: { name: target.pinName, number: target.pinNumber, x: target.x, y: target.y, side: target.side, length: target.length },
    feasible,
    hint,
    plan: {
      kind: KIND, net: NET || null, direction: KIND === 'port' ? DIRECTION : null,
      angle, anchor: { x: chosen.x, y: chosen.y }, offset: chosen.offset,
      bodyRect: chosen.rect,
      realRect: chosen.realRect,
      conflicts: { part: chosen.hitPart, wire: chosen.hitWire, symbols: chosen.hitSymbol },
      candidates: candidates.map((c) => ({ offset: c.offset, x: c.x, y: c.y, hitPart: c.hitPart, hitWire: c.hitWire, hitSymbol: c.hitSymbol })),
    },
    symbolGeometry: {
      source: symSize.source,
      fullBBox: symSize.local || null,
      size: { w: symSize.w, h: symSize.h },
      nameAnchor: symSize.nameAnchor,
      // 与"同侧相邻符号"的最小中心距：两符号高度之和/2 + gap（几何量，不是经验值）
      minCenterDistanceSameSide: symSize.h ? +(symSize.h + SPACING_GAP).toFixed(1) : null,
    },
    applied: APPLY ? placed : null,
    note: APPLY ? '已按 plan 放置' : '仅计算未放置；确认后加 "apply":true 再跑一次',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
