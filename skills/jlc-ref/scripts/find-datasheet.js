/**
 * jlc-ref / find-datasheet.js
 *
 * **按元件型号查规格书**（CLI 内的一步，排在 scan-cbb 之后、web 之前）。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/find-datasheet.js \
 *     --args '{"mpn":"ME6211C33"}' --timeout 90000
 *
 *   # 已知立创编号
 *   --args '{"lcsc":"C82942"}'
 *
 * 参数：
 *   mpn     型号/型号片段（大小写不敏感）
 *   lcsc    立创 C 编号（给了就按编号精确定位，优先于 mpn）
 *   limit   返回条数，默认 8
 *
 * 返回：
 *   hits[]      每个变体：型号、LCSC、封装、厂家、**datasheet 链接**、关键参数（从 description 拆）
 *   variants    按型号前缀归组（同型号不同封装 → 不同规格书，别混用）
 *   hasDatasheet / needsWeb  是否拿到链接；全空就建议转 web
 *   note        结论性提示
 *
 * 说明：这里的 datasheet 是**立创商城查看页链接**（JS 渲染），不是 PDF 正文。
 * 用途是当"出处凭证"，参数从 description 取；引脚/时序仍要厂商 PDF。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const MPN = args.mpn ? String(args.mpn).trim() : '';
const LCSC = args.lcsc ? String(args.lcsc).trim() : '';
const LIMIT = Number.isFinite(Number(args.limit)) ? Number(args.limit) : 8;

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
  if (cmp(v, MIN) < 0) throw new Error('客户端版本过低：' + v + '。请升级：https://lceda.cn/page/download');
  return v;
}
const editorVersion = preflight();

/** "输出极性:正极;工作电压:6V;输出电压:3.3V;" → { 输出极性: '正极', ... } */
function parseParams(desc) {
  const out = {};
  for (const seg of String(desc || '').split(';')) {
    const i = seg.indexOf(':');
    if (i > 0) {
      const k = seg.slice(0, i).trim();
      const val = seg.slice(i + 1).trim();
      if (k && val && val !== '-') out[k] = val;
    }
  }
  return out;
}


try {
  if (!MPN && !LCSC) throw new Error('MISSING_ARG —— 给 mpn 或 lcsc');

  // ── 1. 查器件 ─────────────────────────────────────────────────
  phase = 'searchDevice';
  let raw = [];
  if (LCSC) {
    raw = (await eda.lib_Device.getByLcscIds([LCSC])) || [];
  } else {
    raw = (await eda.lib_Device.search(MPN)) || [];
  }
  if (!raw.length) {
    throw new Error('库内查不到「' + (MPN || LCSC) + '」—— 按 SKILL 阶段 B 去 web 搜 datasheet');
  }

  // ── 2. 整理 ───────────────────────────────────────────────────
  phase = 'map';
  const hits = raw.slice(0, LIMIT).map((x) => {
    const op = x.otherProperty || {};
    const datasheet = op['Datasheet'] || null;
    const ds = datasheet && String(datasheet).trim() ? String(datasheet).trim() : null;
    // 立创商城商品页用的是内部商品 id：datasheet 链接形如
    //   https://item.szlcsc.com/datasheet/<型号>/84106.html  →  商品页 https://item.szlcsc.com/84106.html
    // 商品页上有参数表、数据手册 PDF 下载链接（价格是否可见未验证）
    const m = ds ? ds.match(/\/datasheet\/[^/]+\/(\d+)\.html/) : null;
    const productUrl = m ? ('https://item.szlcsc.com/' + m[1] + '.html') : null;
    return {
      name: x.name,
      lcsc: x.supplierId || null,
      manufacturer: x.manufacturer || '',
      footprint: x.footprintName || op['Supplier Footprint'] || null,
      footprintFamily: String(x.footprintName || op['Supplier Footprint'] || '').split('_')[0] || null,
      datasheet: ds,
      productUrl,
      params: parseParams(x.description),
      description: x.description || null,
      bomClass: op['JLCPCB Part Class'] || null,
    };
  });

  const withDs = hits.filter((h) => h.datasheet);

  // 按**封装族**归组（SOT-23-5_…-BR 与 SOT-23-5_…-BL 属同一族），
  // 一个封装族通常对应一份规格书；族内仍是不同变体。
  const byFootprint = {};
  for (const h of hits) {
    const key = h.footprintFamily || '(未知封装)';
    (byFootprint[key] = byFootprint[key] || []).push(h);
  }
  const variants = Object.entries(byFootprint).map(([footprint, items]) => ({
    footprint,
    parts: items.map((i) => ({ name: i.name, lcsc: i.lcsc, datasheet: i.datasheet, productUrl: i.productUrl })),
  }));
  const multiPkg = variants.length > 1;

  return {
    ok: true,
    editorVersion,
    query: { mpn: MPN || null, lcsc: LCSC || null },
    hasDatasheet: withDs.length > 0,
    needsWeb: withDs.length === 0,
    /** 多封装时必须 ask 用户选一个，不许自己挑 */
    needChoosePackage: multiPkg,
    packageChoices: variants,
    hits,
    variants,
    warnings: [
      withDs.length < hits.length ? (hits.length - withDs.length) + ' 个变体没有 datasheet 链接' : null,
      multiPkg ? '同型号涉及 ' + variants.length + ' 种封装（' + variants.map((v) => v.footprint).join(' / ') + '）：**必须 ask 用户选封装**，不同封装对应不同 LCSC 与规格书' : null,
      hits.some((h) => !h.params || Object.keys(h.params).length === 0) ? '个别变体的 description 为空 → params 为空，取参数时优先用 params 非空的那条' : null,
    ].filter(Boolean),
    note: withDs.length
      ? 'datasheet 是立创商城查看页（不是 PDF 正文）：可作出处凭证，参数用 hits[].params；引脚/时序去厂商 PDF'
      : '库内这些变体都没有 datasheet 链接 —— 按 SKILL 阶段 B 去 web 搜「型号 datasheet pdf」',
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
