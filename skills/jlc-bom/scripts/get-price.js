/**
 * jlc-ref / get-price.js
 *
 * 用**立创 C 编号或型号**查商城价格 / 库存 / 数据手册 PDF —— 走「CLI 定位 + 编辑器内置 fetch 抓页面」。
 *
 * 背景（实测，客户端 4.1.126）：
 *   - CLI 的器件属性里**没有**价格与库存（lib_Device.* 只给型号/封装/参数/LCSC/datasheet）
 *   - 但 `SYS_ClientUrl.request`（编辑器内置 fetch）能直接拉立创商城商品页，**不受 CORS 阻挡**
 *   - 商品页内嵌 `__NEXT_DATA__`（JSON）：库存、最小包装、单位等
 *   - 商品页有 JSON-LD：`offers.price` = 起价（1 片价量级）
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/get-price.js \
 *     --args '{"lcsc":"C82942"}' --timeout 90000
 *     --args '{"mpn":"ME6211C33M5G-N"}'
 *     --args '{"productId":"84106"}'      # 直接给内部商品 id
 *
 * 返回：{ lcsc, mpn, price, currency, stock, minBuy, minWhole, unit, datasheetPdf, productUrl, warnings }
 *
 * 限制：
 *   - **阶梯价**（不同数量的单价）在静态 HTML 里没有（`limitNumberPrice` 为空），只有起价；
 *     要精确阶梯价仍需人打开商品页或另找接口。
 *   - 价格与库存是抓取时的快照，会变；下单前以页面为准。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const LCSC = args.lcsc ? String(args.lcsc).trim() : '';
const MPN = args.mpn ? String(args.mpn).trim() : '';
const PRODUCT_ID = args.productId ? String(args.productId).trim() : '';

let phase = 'init';
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('t' + Math.random(), ms, r));

function preflight() {
  const MIN = '4.1.83';
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

/** 从 datasheet 链接里取内部商品 id：/datasheet/<型号>/84106.html → 84106 */
function productIdFromDatasheet(ds) {
  const m = String(ds || '').match(/\/datasheet\/[^/]+\/(\d+)\.html/);
  return m ? m[1] : null;
}

async function resolveDevice() {
  let hit = null;
  if (LCSC) {
    const r = (await eda.lib_Device.getByLcscIds([LCSC])) || [];
    hit = r[0] || null;
  } else if (MPN) {
    const r = (await eda.lib_Device.search(MPN)) || [];
    hit = r.find((x) => String(x.name).toLowerCase() === MPN.toLowerCase()) || r[0] || null;
  }
  return hit;
}

try {
  let prodId = PRODUCT_ID;
  let lcsc = LCSC || null;
  let mpn = MPN || null;

  if (!prodId) {
    phase = 'locate';
    const dev = await resolveDevice();
    if (!dev) throw new Error('库内查不到「' + (LCSC || MPN) + '」—— 给 productId 或换型号');
    const op = dev.otherProperty || {};
    lcsc = op['Supplier Part'] || lcsc;
    mpn = op['Manufacturer Part'] || dev.name || mpn;
    prodId = productIdFromDatasheet(op['Datasheet']);
    if (!prodId) throw new Error('该器件的 datasheet 链接里没有商品 id（链接为空或格式变了）—— 请人工查');
  }

  // ── 抓商品页（编辑器内置 fetch，不受 CORS 限制）────────────────
  phase = 'fetch';
  const url = 'https://item.szlcsc.com/' + prodId + '.html';
  const resp = await eda.sys_ClientUrl.request(url, 'GET');
  if (!resp || resp.status !== 200) throw new Error('抓取失败，HTTP ' + (resp && resp.status));
  const html = await resp.text();

  // ── 解析 __NEXT_DATA__ ────────────────────────────────────────
  phase = 'parse';
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  let rec = {}, wd = {};
  if (m) {
    try {
      const data = JSON.parse(m[1]);
      wd = data?.props?.pageProps?.webData || {};
      rec = wd.productRecord || {};
    } catch (e) { /* 结构变了就只靠 JSON-LD */ }
  }

  // ── 解析价格：JSON-LD 的 offers.price（多重兜底）───────────────
  phase = 'price';
  let price = null, currency = null, priceSource = null;

  // 1) ld+json 块（属性顺序不定，用宽松匹配）
  const ldRe = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g;
  let lm;
  while ((lm = ldRe.exec(html)) !== null) {
    try {
      const obj = JSON.parse(lm[1]);
      const cand = Array.isArray(obj) ? obj.find((o) => o && o.offers) : obj;
      const offers = cand && cand.offers;
      if (offers && offers.price !== undefined && offers.price !== null) {
        price = Number(offers.price);
        currency = offers.priceCurrency || 'CNY';
        priceSource = 'json-ld';
        break;
      }
    } catch (e) { /* 下一个 */ }
  }

  // 2) 直接在 HTML 里找 "offers":{... "price": 数字
  if (price === null) {
    const m2 = html.match(/"offers"\s*:\s*\{[^{}]*?"price"\s*:\s*([\d.]+)/);
    if (m2) { price = Number(m2[1]); currency = 'CNY'; priceSource = 'offers-regex'; }
  }

  // 3) meta description 里的「价格￥0.1723元」
  if (price === null) {
    const m3 = html.match(/价格\s*[￥¥]\s*([\d.]+)\s*元/);
    if (m3) { price = Number(m3[1]); currency = 'CNY'; priceSource = 'meta-description'; }
  }

  // ── 数据手册 PDF ──────────────────────────────────────────────
  let pdf = null;
  const ft = rec.fileTypeVOList || [];
  const pdfGroup = ft.find((x) => x.fileType === 'pdf_property');
  const first = pdfGroup && pdfGroup.detailVOList && pdfGroup.detailVOList[0];
  if (first && first.fileUrl) pdf = 'https://atta.szlcsc.com' + first.fileUrl;

  const warnings = [];
  if (price === null) warnings.push('没解析到价格（页面结构可能变了）');
  warnings.push('只有起价，没有阶梯价：不同数量的单价需人工在商品页确认');
  warnings.push('价格/库存为抓取时快照，下单前以页面为准');

  return {
    ok: true,
    editorVersion,
    query: { lcsc, mpn, productId: prodId },
    productUrl: url,
    price,
    priceSource,
    currency,
    stock: rec.stockNumber ?? null,
    validStock: rec.validStockNumber ?? null,
    minBuy: rec.minBuyNumber ?? null,
    minWhole: rec.minWholeNumber ?? null,
    unit: rec.productUnit || null,
    packaging: rec.productArrange || null,
    datasheetPdf: pdf,
    fetchedAt: new Date().toISOString(),
    warnings,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
