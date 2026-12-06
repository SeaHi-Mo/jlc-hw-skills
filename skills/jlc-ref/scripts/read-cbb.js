/**
 * jlc-ref / read-cbb.js
 *
 * 把一个复用模块（CBB）读成**结构化数据**交给 agent —— 不需要看图片。
 *
 * 用法：
 *   # A) 把模块放进当前工程第一页，然后读成数据（写操作）
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/read-cbb.js \
 *     --args '{"keyword":"降压"}' --timeout 180000
 *
 *   # B) 不放置，只把当前图页已有的电路读成数据（只读）
 *   --args '{"parseOnly":true}'
 *
 *   # C) 只看模块自带的文字描述，不落图（只读）
 *   --args '{"keyword":"降压","descriptionOnly":true}'
 *
 * 返回：
 *   description   模块自带的「功能 / 关键参数 / 接口 / 供电 / 封装 / 应用要点」纯文本
 *   components[]  位号、型号、封装、LCSC、厂家、datasheet 链接、BOM 分类
 *   nets[]        每个网络名 + 挂在上面的引脚（位号-脚号）
 *   raw           原始网表片段（调试用，已截断）
 *
 * 数据来源：lib_Cbb.search/get + sch_Netlist.getNetlist('Protel2')
 * （Protel2 是按网络分组的文本；JLCEDA 格式是 JSON，但连接关系在 components[].pins 里）
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PARSE_ONLY = args.parseOnly === true;
const DESC_ONLY = args.descriptionOnly === true;
const KEYWORD = args.keyword ? String(args.keyword).trim() : (args.lcsc ? String(args.lcsc).trim() : '');

let phase = 'init';
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('t' + Math.random(), ms, r));

function preflight() {
  const MIN = '4.1.83';
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  const v = String(eda.sys_Environment.getEditorCurrentVersion() || '');
  const cmp = (a, b) => {
    const pa = a.split(/[.\-+]/).map((n) => parseInt(n, 10) || 0);
    const pb = b.split(/[.\-+]/).map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
    return 0;
  };
  if (cmp(v, MIN) < 0) throw new Error('客户端版本过低：' + v + '，至少 ' + MIN + '。请升级：https://lceda.cn/page/download');
  return v;
}
const editorVersion = preflight();

async function searchCbb(keyword) {
  let lastErr = null;
  for (let i = 0; i < 4; i++) {
    try { return (await eda.lib_Cbb.search(keyword, undefined, undefined, 5)) || []; }
    catch (e) { lastErr = e; await sleep(1500); }
  }
  throw new Error('CBB 搜索失败：' + ((lastErr && lastErr.message) || lastErr));
}

/** Protel2 网表 → { components, nets } */
function parseProtel2(text) {
  const lines = String(text || '').split(/\r?\n/);
  const components = [];
  const nets = [];
  let mode = null;      // 'component' | 'net'
  let cur = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line === '[') { mode = 'component'; cur = {}; continue; }
    if (line === ']') { if (mode === 'component' && cur) components.push(cur); mode = null; cur = null; continue; }
    if (line === '(') { mode = 'net'; cur = { name: null, pins: [] }; continue; }
    if (line === ')') { if (mode === 'net' && cur) nets.push(cur); mode = null; cur = null; continue; }

    if (mode === 'net' && cur) {
      if (cur.name === null) cur.name = line;
      else cur.pins.push(line);
    }
  }

  // component 块是「键 / 值」交替出现，这里按已知键抽取，避免误判
  return { components: components.map((c) => c), nets };
}

/** 从「键/值交替」的原始行里抽字段 */
function extractComponentBlocks(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim());
  const out = [];
  let inComp = false;
  let buf = [];
  for (const l of lines) {
    if (l === '[') { inComp = true; buf = []; continue; }
    if (l === ']') {
      if (inComp) {
        const kv = {};
        for (let i = 0; i + 1 < buf.length; i += 2) kv[buf[i]] = buf[i + 1];
        out.push({
          designator: kv['Designator'] || kv['DESIGNATOR'] || null,
          partType: kv['PARTTYPE'] || kv['Manufacturer Part'] || null,
          footprint: kv['FOOTPRINT'] || kv['Supplier Footprint'] || null,
          lcsc: kv['Supplier Part'] || null,
          manufacturer: kv['Manufacturer'] || null,
          description: kv['DESCRIPTION'] || null,
          datasheet: kv['Datasheet'] || null,
          bomClass: kv['JLCPCB Part Class'] || null,
          name: kv['Name'] || null,
          reuseBlock: kv['Reuse Block'] || null,
        });
      }
      inComp = false; buf = [];
      continue;
    }
    if (inComp) buf.push(l);
  }
  return out;
}

try {
  const out = { ok: true, editorVersion, write: false };

  // ── 1.（可选）定位并放置模块 ───────────────────────────────────
  if (!PARSE_ONLY) {
    phase = 'locateCbb';
    let cbb = null;
    if (args.cbbUuid) {
      // 精确锁定：把 scan-cbb 命中（或 find-ref 拿到）的模块直接读出来
      cbb = { uuid: String(args.cbbUuid).trim(), libraryUuid: args.libraryUuid ? String(args.libraryUuid).trim() : undefined };
    } else {
      if (!KEYWORD) throw new Error('MISSING_ARG —— 给 keyword / lcsc / cbbUuid，或 parseOnly:true 读当前页');
      const hits = await searchCbb(KEYWORD);
      if (!hits.length) throw new Error('库内没有匹配「' + KEYWORD + '」的复用模块（→ 走 web 检索）');
      // lcsc 精确优先：避免只取搜索第一条（那可能是 scan 已判为不合格的料）
      if (args.lcsc) {
        const want = String(args.lcsc).trim().toLowerCase();
        cbb = hits.find((h) => String(h.name || '').toLowerCase().startsWith(want + '-')) || null;
        if (!cbb) {
          throw new Error('关键字「' + KEYWORD + '」的命中里没有 ' + args.lcsc +
            '（可选：' + hits.map((h) => h.name).join(', ') + '）');
        }
      } else {
        cbb = hits[0];
      }
    }

    phase = 'cbbDetail';
    const detail = await eda.lib_Cbb.get(cbb.uuid, cbb.libraryUuid);
    if (!detail) throw new Error('取不到模块详情');
    out.cbb = {
      name: detail.name || cbb.name || null,
      cbbUuid: cbb.uuid,
      libraryUuid: detail.libraryUuid || cbb.libraryUuid,
      description: detail.description || null,
    };

    if (DESC_ONLY) return out;   // 只要文字描述，不落图
    if (args.noPlace === true) { // 明确不落图：只回模块信息
      out.placed = false;
      out.note = 'noPlace:true —— 只返回模块信息，未落图';
      return out;
    }

    phase = 'place';   // 下面这一步会改工程
    out.write = true;  // 告诉调用方这是写操作
    const proj = await eda.dmt_Project.getCurrentProjectInfo();
    if (!proj || !proj.uuid) throw new Error('当前没有打开的工程 —— 先建一个一次性工程');
    const schs = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
    const pages = ((await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [])
      .filter((p) => p.parentSchematicUuid === schs[0].uuid);
    if (!pages.length) throw new Error('当前原理图没有图页');
    const tabId = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
    if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId))) throw new Error('图页没打开');

    // 幂等护栏：这一页如果已经放过同名复用模块，就不再放第二次（否则电路会叠两份）
    let already = false;
    try {
      const before = await eda.sch_Netlist.getNetlist('Protel2');
      const name = out.cbb.name || '';
      already = name ? new RegExp('Reuse Block\\s*\\r?\\n\\s*' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(String(before)) : false;
    } catch (e) { /* 读不到就按未放置处理 */ }

    if (already) {
      out.placed = false;
      out.reusedExisting = true;
      out.note = '当前页已存在该复用模块，跳过放置（避免重复叠电路）';
    } else {
      phase = 'place';
      const board = (detail.boards || [])[0];
      if (!board || !board.schematic) throw new Error('模块里没有可放置的原理图');
      const placed = await eda.sch_PrimitiveComponent.placeCbbSchematicPage(
        { libraryUuid: out.cbb.libraryUuid, cbbUuid: cbb.uuid, uuid: board.schematic }, 200, 200
      );
      if (!placed) throw new Error('placeCbbSchematicPage 返回 false');
      await sleep(2000);
      out.placed = true;
    }
  }

  // ── 2. 读成数据 ───────────────────────────────────────────────
  phase = 'netlist';
  const protel = await eda.sch_Netlist.getNetlist('Protel2');
  if (!protel) throw new Error('网表为空（图页里可能没有电路）');
  const parsed = parseProtel2(protel);
  out.components = extractComponentBlocks(protel);
  out.nets = parsed.nets;
  out.counts = { components: out.components.length, nets: out.nets.length };
  out.raw = String(protel).slice(0, 1200);
  return out;
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
