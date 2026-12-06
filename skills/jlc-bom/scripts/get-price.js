/**
 * jlc-bom / get-price.js
 *
 * 用**立创 C 编号或型号**查商城**起价**与库存 —— 「CLI 定位 + 编辑器内置 fetch 抓商品页」。
 * 支持单颗与整张 BOM 批量。
 *
 * 背景（实测，客户端 4.1.126）：
 *   - CLI 原生命令没有价格字段（`doc api --search price` 0 命中，器件属性也无价格/库存）
 *   - 但 `SYS_ClientUrl.request`（编辑器内置 fetch）能直接拉立创商城商品页，**不受 CORS 阻挡**
 *   - 商品页：JSON-LD 的 `offers.price` = 起价；`__NEXT_DATA__` = 库存/起订/整包/单位/PDF
 *   - 商品页 URL 用**内部商品 id**（`item.szlcsc.com/84106.html`），id 从器件 Datasheet 链接解析
 *
 * 口径：**只用起价**（1 片量级）。阶梯价不取——静态页面 `limitNumberPrice` 为空，且已确认按起价估算即可。
 *
 * 用法：
 *   # 单颗
 *   --args '{"lcsc":"C82942"}'
 *   --args '{"mpn":"ME6211C33M5G-N"}'
 *   --args '{"productId":"84106"}'
 *
 *   # 整张 BOM（qty 参与合计）
 *   --args '{"parts":[{"lcsc":"C82942","qty":1},{"lcsc":"C1525","qty":8}]}'
 *
 * 返回：
 *   单颗：{ price, currency, stock, minBuy, minWhole, unit, packaging, datasheetPdf, productUrl }
 *   批量：{ items:[{lcsc,mpn,qty,price,stock,subtotal,error}], total, currency, failed }
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const LCSC = args.lcsc ? String(args.lcsc).trim() : '';
const MPN = args.mpn ? String(args.mpn).trim() : '';
const PRODUCT_ID = args.productId ? String(args.productId).trim() : '';
const PARTS = Array.isArray(args.parts) ? args.parts : null;

let phase = 'init';
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('t' + Math.random(), ms, r));

function preflight() {
  const MIN = '4.1.83';
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

/** /datasheet/<型号>/84106.html → 84106 */
function productIdFromDatasheet(ds) {
  const m = String(ds || '').match(/\/datasheet\/[^/]+\/(\d+)\.html/);
  return m ? m[1] : null;
}

/** 定位器件 → { lcsc, mpn, datasheet, productId } */
async function resolveDevice({ lcsc, mpn, productId }) {
  if (productId) return { lcsc: lcsc || null, mpn: mpn || null, productId: String(productId) };
  let hit = null;
  if (lcsc) {
    const r = (await eda.lib_Device.getByLcscIds([lcsc])) || [];
    hit = r[0] || null;
  } else if (mpn) {
    const r = (await eda.lib_Device.search(mpn)) || [];
    hit = r.find((x) => String(x.name).toLowerCase() === String(mpn).toLowerCase()) || r[0] || null;
  }
  if (!hit) throw new Error('库内查不到「' + (lcsc || mpn) + '」');
  const op = hit.otherProperty || {};
  const pid = productIdFromDatasheet(op['Datasheet']);
  if (!pid) throw new Error('datasheet 链接里没有商品 id（链接为空或格式变了）：' + (op['Datasheet'] || '(空)'));
  return {
    lcsc: op['Supplier Part'] || lcsc || null,
    mpn: op['Manufacturer Part'] || hit.name || mpn || null,
    productId: pid,
  };
}

/** 抓商品页并解析 */
async function fetchProduct(productId) {
  const url = 'https://item.szlcsc.com/' + productId + '.html';
  const resp = await eda.sys_ClientUrl.request(url, 'GET');
  if (!resp || resp.status !== 200) throw new Error('抓取失败 HTTP ' + (resp && resp.status));
  const html = await resp.text();

  // __NEXT_DATA__（库存等）
  let rec = {};
  const nd = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (nd) {
    try {
      const data = JSON.parse(nd[1]);
      rec = (data?.props?.pageProps?.webData || {}).productRecord || {};
    } catch (e) { /* 结构变了就只靠 JSON-LD */ }
  }

  // 价格：JSON-LD offers → 正则兜底 → meta 描述
  let price = null, priceSource = null;
  const ldRe = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g;
  let lm;
  while ((lm = ldRe.exec(html)) !== null) {
    try {
      const obj = JSON.parse(lm[1]);
      const cand = Array.isArray(obj) ? obj.find((o) => o && o.offers) : obj;
      const offers = cand && cand.offers;
      if (offers && offers.price !== undefined && offers.price !== null) {
        price = Number(offers.price); priceSource = 'json-ld'; break;
      }
    } catch (e) { /* 下一个 */ }
  }
  if (price === null) {
    const m2 = html.match(/"offers"\s*:\s*\{[^{}]*?"price"\s*:\s*([\d.]+)/);
    if (m2) { price = Number(m2[1]); priceSource = 'offers-regex'; }
  }
  if (price === null) {
    const m3 = html.match(/价格\s*[￥¥]\s*([\d.]+)\s*元/);
    if (m3) { price = Number(m3[1]); priceSource = 'meta-description'; }
  }

  // 数据手册 PDF
  const pdfGroup = (rec.fileTypeVOList || []).find((x) => x.fileType === 'pdf_property');
  const firstFile = pdfGroup && pdfGroup.detailVOList && pdfGroup.detailVOList[0];
  const datasheetPdf = firstFile && firstFile.fileUrl ? ('https://atta.szlcsc.com' + firstFile.fileUrl) : null;

  return {
    productUrl: url,
    price,
    priceSource,
    currency: 'CNY',
    stock: rec.stockNumber ?? null,
    validStock: rec.validStockNumber ?? null,
    minBuy: rec.minBuyNumber ?? null,
    minWhole: rec.minWholeNumber ?? null,
    unit: rec.productUnit || null,
    packaging: rec.productArrange || null,
    datasheetPdf,
  };
}

try {
  const meta = { priceKind: 'starting', note: '价格为起价（1 片量级），按此估算即可；库存为抓取时快照' };

  // ── 批量：整张 BOM ────────────────────────────────────────────
  if (PARTS) {
    if (!PARTS.length) throw new Error('parts 为空');
    phase = 'batch';
    const items = [];
    let total = 0, failed = 0;
    for (const p of PARTS) {
      const qty = Number.isFinite(Number(p.qty)) ? Number(p.qty) : 1;
      try {
        const dev = await resolveDevice({ lcsc: p.lcsc, mpn: p.mpn, productId: p.productId });
        const info = await fetchProduct(dev.productId);
        const subtotal = info.price === null ? null : Number((info.price * qty).toFixed(4));
        if (subtotal === null) failed++; else total += subtotal;
        items.push({
          lcsc: dev.lcsc, mpn: dev.mpn, qty,
          price: info.price, stock: info.stock, subtotal,
          productUrl: info.productUrl, error: info.price === null ? '未解析到价格' : null,
        });
      } catch (e) {
        failed++;
        items.push({ lcsc: p.lcsc || null, mpn: p.mpn || null, qty, price: null, subtotal: null, error: String((e && e.message) || e) });
      }
      await sleep(250);   // 别把商城打疼
    }
    return { ok: true, editorVersion, ...meta, items, total: Number(total.toFixed(4)), currency: 'CNY', failed };
  }

  // ── 单颗 ──────────────────────────────────────────────────────
  phase = 'locate';
  const dev = await resolveDevice({ lcsc: LCSC, mpn: MPN, productId: PRODUCT_ID });

  phase = 'fetch';
  const info = await fetchProduct(dev.productId);

  return {
    ok: true,
    editorVersion,
    ...meta,
    query: dev,
    ...info,
    fetchedAt: new Date().toISOString(),
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
