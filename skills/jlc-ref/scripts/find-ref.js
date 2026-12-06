/**
 * jlc-ref / find-ref.js
 *
 * 在**库内**找参考电路与器件（CLI 能覆盖的那一半）：
 *   - 复用模块（CBB）：立创体系里的「芯片级参考电路块」，命名形如 C2889165-TMI3113B（LCSC号-型号）
 *   - 器件：符号/封装/3D 齐全，带 LCSC 号，可直接交给 jlc-lib
 *
 * 用法：
 *   # 按关键字搜（同时搜 CBB 与器件）
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/find-ref.js \
 *     --args '{"keyword":"电源"}' --timeout 90000
 *
 *   # 只要 CBB / 只要器件
 *   --args '{"keyword":"MP1476","kind":"cbb"}'
 *   --args '{"keyword":"MP1476","kind":"device"}'
 *
 *   # 按立创 C 编号精确定位器件
 *   --args '{"lcsc":["C316459","C1525"],"kind":"device"}'
 *
 *   # 看某个复用模块的详情（拿到图页信息，供 placeCbbSchematicPage 使用）
 *   --args '{"cbbUuid":"<uuid>","libraryUuid":"<lib>"}'
 *
 * 返回：{ cbb:[...], devices:[...], detail:{...} }
 * 说明：CBB 库在客户端冷启动约 2 秒内未就绪会抛 DOCUMENT_NOT_READY，脚本自动重试。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const KEYWORD = args.keyword ? String(args.keyword).trim() : '';
const KIND = (args.kind || 'both').toLowerCase();
const LIMIT = Number.isFinite(Number(args.limit)) ? Number(args.limit) : 8;
const LCSCS = Array.isArray(args.lcsc) ? args.lcsc : (args.lcsc ? [String(args.lcsc)] : []);
const CBB_UUID = args.cbbUuid ? String(args.cbbUuid).trim() : '';

let phase = 'init';
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('t' + Math.random(), ms, r));

function preflight() {
  const MIN = '4.1.83';
  if (typeof eda === 'undefined' || !eda.sys_Environment) {
    throw new Error('不在编辑器环境里 —— 必须通过 lceda-pro invoke 在桌面客户端中执行');
  }
  if (!eda.sys_Environment.isClient()) {
    throw new Error('当前不是桌面客户端。请安装桌面客户端：https://lceda.cn/page/download');
  }
  const v = String(eda.sys_Environment.getEditorCurrentVersion() || '');
  const cmp = (a, b) => {
    const pa = a.split(/[.\-+]/).map((n) => parseInt(n, 10) || 0);
    const pb = b.split(/[.\-+]/).map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
    return 0;
  };
  if (cmp(v, MIN) < 0) {
    throw new Error('客户端版本过低：当前 ' + v + '，至少需要 ' + MIN + '。请升级：https://lceda.cn/page/download');
  }
  return v;
}
const editorVersion = preflight();

// "C2889165-TMI3113B" -> { lcsc: "C2889165", mpn: "TMI3113B" }
const parseCbbName = (name) => {
  const m = String(name || '').match(/^(C\d+)[-_](.+)$/);
  return m ? { lcsc: m[1], mpn: m[2] } : { lcsc: null, mpn: String(name || '') };
};

async function searchCbb(keyword, limit) {
  let lastErr = null;
  for (let i = 0; i < 4; i++) {
    try {
      const raw = (await eda.lib_Cbb.search(keyword, undefined, undefined, limit)) || [];
      return raw.map((x) => {
        const p = parseCbbName(x.name);
        return {
          name: x.name,
          lcsc: p.lcsc,
          mpn: p.mpn,
          uuid: x.uuid,
          libraryUuid: x.libraryUuid,
          classification: x.classification || null,
          description: x.description || null,
          updated: x.updateTimestamp || null,
        };
      });
    } catch (e) {
      lastErr = e;
      await sleep(1500);   // 冷启动后库列表仍在初始化
    }
  }
  throw new Error('CBB 搜索失败（重试 4 次）：' + ((lastErr && lastErr.message) || lastErr));
}

/**
 * 统一器件映射。
 * 注意：lib_Device.search 返回的顶层字段（supplierId/footprintName/…）在
 * lib_Device.getByLcscIds 的返回里**不存在**，直接按顶层取会得到一片 null（实测缺陷）。
 * 所以统一从 otherProperty 取，两条路径输出结构一致。
 */
function mapDevice(x) {
  const op = x.otherProperty || {};
  return {
    name: op['Manufacturer Part'] || x.name || null,
    lcsc: op['Supplier Part'] || x.supplierId || null,
    manufacturer: op['Manufacturer'] || x.manufacturer || null,
    symbol: x.symbolName || null,
    footprint: op['Supplier Footprint'] || null,          // 短封装名，如 SOT-23-5
    footprintFull: x.footprintName || null,               // 库内完整封装名
    model3D: x.model3DName || null,
    description: op['Description'] || x.description || null,
    partClass: op['JLCPCB Part Class'] || null,
    datasheet: op['Datasheet'] || null,
    uuid: x.uuid,
    libraryUuid: x.libraryUuid,
  };
}

async function searchDevices(keyword, limit) {
  const raw = (await eda.lib_Device.search(keyword)) || [];
  return raw.slice(0, limit).map(mapDevice);
}

/** getByLcscIds 的返回字段不全 → 逐个 lib_Device.get 补全 */
async function devicesByLcsc(lcscs) {
  const raw = (await eda.lib_Device.getByLcscIds(lcscs)) || [];
  const out = [];
  for (const x of raw) {
    let full = null;
    try { full = await eda.lib_Device.get(x.uuid, x.libraryUuid); } catch (e) { /* 补全失败就用原对象 */ }
    const prop = (full && full.property) || {};
    const merged = Object.assign({}, x, {
      otherProperty: prop.otherProperty || x.otherProperty || {},
      name: (full && full.name) || x.name,
      libraryUuid: (full && full.libraryUuid) || x.libraryUuid,
    });
    out.push(mapDevice(merged));
  }
  return out;
}

try {
  const out = { ok: true, editorVersion, keyword: KEYWORD || null, kind: KIND };

  // ── 模式 A：看某个复用模块的详情 ────────────────────────────────
  if (CBB_UUID) {
    phase = 'cbbDetail';
    const item = await eda.lib_Cbb.get(CBB_UUID, args.libraryUuid ? String(args.libraryUuid) : undefined);
    out.detail = { cbbUuid: CBB_UUID, item: item || null, keys: item ? Object.keys(item) : [] };
    return out;
  }

  if (!KEYWORD && LCSCS.length === 0) {
    throw new Error('MISSING_ARG —— 至少给 keyword 或 lcsc；或给 cbbUuid 看详情');
  }

  // ── 模式 B：按 C 编号取器件 ────────────────────────────────────
  if (LCSCS.length > 0) {
    phase = 'deviceByLcsc';
    out.devices = await devicesByLcsc(LCSCS);
  }

  // ── 模式 C：关键字搜 CBB ───────────────────────────────────────
  if (KEYWORD && (KIND === 'cbb' || KIND === 'both')) {
    phase = 'cbbSearch';
    out.cbb = await searchCbb(KEYWORD, LIMIT);
  }

  // ── 模式 D：关键字搜器件 ───────────────────────────────────────
  if (KEYWORD && (KIND === 'device' || KIND === 'both') && LCSCS.length === 0) {
    phase = 'deviceSearch';
    out.devices = await searchDevices(KEYWORD, LIMIT);
  }

  out.counts = { cbb: (out.cbb || []).length, devices: (out.devices || []).length };
  return out;
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
