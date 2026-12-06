/**
 * jlc-ref / scan-cbb.js
 *
 * **不知道模块名、只知道要什么功能**时，按功能扫库内复用模块（CBB），并给出匹配理由。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/scan-cbb.js \
 *     --args '{"need":"12V 输入降到 5V，2A 输出"}' --timeout 120000
 *
 * 参数：
 *   need        自然语言需求（中文/英文都行）：电压、电流、功能词随便写
 *   keywords    可选，直接指定要扫的库内关键词（数组）；不给则按 need 自动展开
 *   limit       返回条数，默认 8（每条带 1–1.5KB description；只要理由时给 2–3）
 *   perKeyword  每个关键词取多少条，默认 20（扫得全一点再去重排序）
 *   browse      true 时忽略 need，用空关键字扫一遍全库（单次拉取，不分页；库目前只有个位数模块）
 *
 * 返回：
 *   parsed      从 need 里解析出的指标 { vin, vout, iout, functions[] }
 *   hits[]      候选模块：name/lcsc/mpn/score/reasons/specs/description
 *   tried       实际搜过的关键词与各自命中数（排查"为什么没结果"用）
 *
 * 说明：库内搜索是**关键字**检索，不是语义检索。所以这里做的是
 * 「功能词 → 关键词扩展 → 去重 → 按参数打分」，打分是启发式，理由是给人看的。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const NEED = args.need ? String(args.need).trim() : '';
const LIMIT = Number.isFinite(Number(args.limit)) ? Number(args.limit) : 8;
const PER_KW = Number.isFinite(Number(args.perKeyword)) ? Number(args.perKeyword) : 20;
const BROWSE = args.browse === true;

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

// 功能词 → 库内可能出现的搜索词（库内模块名多是型号，靠 description 里的功能词命中）
const FUNCTION_WORDS = [
  { hit: ['降压', 'buck', 'dc-dc', 'dcdc', 'step-down', '降到', '降为', '降转'], kws: ['降压', 'DC-DC', '同步降压'] },
  { hit: ['升压', 'boost', 'step-up'], kws: ['升压', 'BOOST'] },
  { hit: ['升降压', 'buck-boost'], kws: ['升降压'] },
  { hit: ['ldo', '线性稳压', '低压差', '线性'], kws: ['LDO', '线性稳压'] },
  { hit: ['充电', 'charger', '锂电'], kws: ['充电', '锂电池充电'] },
  { hit: ['保护', 'esd', 'tvs'], kws: ['保护', 'ESD', 'TVS'] },
  { hit: ['电平转换', 'level shift', 'level'], kws: ['电平转换'] },
  { hit: ['mos', '负载开关', 'load switch'], kws: ['MOS', '负载开关'] },
  { hit: ['基准', 'reference', 'vref'], kws: ['基准', '电压基准'] },
  { hit: ['运放', 'opamp', '放大器'], kws: ['运放', '运算放大器'] },
  { hit: ['比较器', 'comparator'], kws: ['比较器'] },
  { hit: ['adc', '采样'], kws: ['ADC'] },
  { hit: ['dac', '数模转换'], kws: ['DAC'] },
  { hit: ['485', 'rs485'], kws: ['RS485', '485'] },
  { hit: ['can', 'canfd'], kws: ['CAN'] },
  { hit: ['usb', 'typec', 'type-c'], kws: ['USB', 'Type-C'] },
  { hit: ['以太网', 'ethernet', 'phy', 'rj45'], kws: ['以太网', 'PHY', '网口'] },
  { hit: ['隔离', 'isolator'], kws: ['隔离'] },
  { hit: ['电机', 'motor', '驱动'], kws: ['电机驱动'] },
  { hit: ['音频', '功放', 'audio', 'amp'], kws: ['音频', '功放'] },
  { hit: ['复位', 'reset', '看门狗', 'watchdog'], kws: ['复位', '看门狗'] },
  { hit: ['晶振', '晶体', 'crystal', 'oscillator', '时钟'], kws: ['晶振', '晶体', '有源晶振'] },
  { hit: ['无线', 'wifi', 'lora', 'ble', '蓝牙'], kws: ['无线', 'WiFi', '蓝牙', 'LoRa'] },
  { hit: ['显示', 'lcd', 'oled', '屏幕'], kws: ['显示', 'OLED', 'LCD'] },
];

/** 从 need 里解析电压/电流与功能词 */
function parseNeed(need) {
  const t = String(need || '');
  const lower = t.toLowerCase();

  // 收集所有 xV 及其位置
  const vols = [];
  const re = /(\d+(?:\.\d+)?)\s*v\b/gi;
  let m;
  while ((m = re.exec(t)) !== null) {
    vols.push({ val: Number(m[1]), index: m.index });
  }

  // 优先用「方向动词」切分：动词前=输入，动词后=输出（"12V 降到 5V" 这种最常见）
  const verb = t.match(/降到|降至|降为|转成|转到|转换|→|->|升到|升至|step[- ]?down|step[- ]?up/i);
  let vin = null, vout = null;

  if (verb && vols.length >= 2) {
    const before = vols.filter((v) => v.index < verb.index);
    const after = vols.filter((v) => v.index > verb.index);
    if (before.length) vin = before[0].val;
    if (after.length) vout = after[0].val;
  }

  // 没有方向动词：按"最近的前置关键词"判定，找不到关键词的按出现顺序补位
  if (vin === null || vout === null) {
    const unlabeled = [];
    for (const v of vols) {
      if (v.val === vin || v.val === vout) continue;
      const pre = lower.slice(Math.max(0, v.index - 8), v.index);
      if (/输入|\bin\b|input|vin|from/.test(pre)) { if (vin === null) vin = v.val; else unlabeled.push(v.val); }
      else if (/输出|\bout\b|output|vout|to/.test(pre)) { if (vout === null) vout = v.val; else unlabeled.push(v.val); }
      else unlabeled.push(v.val);
    }
    const queue = unlabeled.slice();
    if (vin === null && queue.length) vin = queue.shift();
    if (vout === null && queue.length) vout = queue.shift();
  }

  // 电流：2A / 2.5 A / 500mA（排除 2.54mm 这类）
  let iout = null;
  const curMa = t.match(/(\d+(?:\.\d+)?)\s*ma\b/i);
  const curA = t.match(/(\d+(?:\.\d+)?)\s*a(?![a-z])/i);
  if (curMa) iout = Number(curMa[1]) / 1000;
  else if (curA) iout = Number(curA[1]);

  const functions = FUNCTION_WORDS
    .filter((f) => f.hit.some((h) => lower.includes(h)))
    .map((f) => f.hit[0]);

  // 只有一个电压、且功能词是"输出侧"器件时（LDO/基准），把它当输出电压
  const outputSideFn = functions.some((f) => ['ldo', '基准'].includes(f));
  if (!verb && vout === null && vin !== null && outputSideFn) { vout = vin; vin = null; }

  return { vin, vout, iout, functions, voltageTokens: vols.map((v) => v.val) };
}

/** 从 description 里抽规格 */
function parseSpecs(desc) {
  const d = String(desc || '');
  const grab = (re) => { const m = d.match(re); return m ? m.slice(1).map((x) => (x === undefined ? null : Number(x))) : null; };

  // 输入 2.7-5.5V / 工作电压:4.5V~18V / 输入电压 3.8-36V
  let vinRange = grab(/(?:输入|工作电压|Vin|VIN)[^0-9]{0,6}(\d+(?:\.\d+)?)\s*v?\s*[-~～至]\s*(\d+(?:\.\d+)?)\s*v/i);
  // 输出 3A / 输出电流:3A
  let ioutMax = grab(/(?:输出电流|输出电流[:：]|Iout|IOUT)[^0-9]{0,6}(\d+(?:\.\d+)?)\s*a/i) ||
                grab(/输出\s*(\d+(?:\.\d+)?)\s*a/i);
  // 输出电压 600mV~5.5V / 输出可调 1-24V
  let voutRange = grab(/(?:输出电压|Vout|VOUT)[^0-9]{0,6}(\d+(?:\.\d+)?)\s*v?\s*[-~～至]\s*(\d+(?:\.\d+)?)\s*v/i);
  // 默认输出 5V/3A
  const def = d.match(/默认输出\s*(\d+(?:\.\d+)?)\s*v\s*\/\s*(\d+(?:\.\d+)?)\s*a/i);
  const defaultOut = def ? { v: Number(def[1]), i: Number(def[2]) } : null;
  // 封装
  const pkg = (d.match(/封装｜\s*([^\n]+)/) || [])[1] || null;

  return {
    vinMin: vinRange ? vinRange[0] : null,
    vinMax: vinRange ? vinRange[1] : null,
    ioutMax: ioutMax ? ioutMax[0] : null,
    voutMin: voutRange ? voutRange[0] : null,
    voutMax: voutRange ? voutRange[1] : null,
    defaultOut,
    pkg,
  };
}

/** 打分（启发式，理由给人看） */
function scoreHit(item, parsed) {
  const reasons = [];
  let score = 0;
  const s = item.specs;

  if (parsed.vin !== null && s.vinMin !== null && s.vinMax !== null) {
    if (parsed.vin >= s.vinMin && parsed.vin <= s.vinMax) { score += 4; reasons.push('输入 ' + parsed.vin + 'V 落在 ' + s.vinMin + '-' + s.vinMax + 'V 范围内'); }
    else { reasons.push('输入 ' + parsed.vin + 'V 超范围（' + s.vinMin + '-' + s.vinMax + 'V）'); score -= 4; }
  }
  if (parsed.vout !== null) {
    const inRange = s.voutMin !== null && s.voutMax !== null && parsed.vout >= s.voutMin && parsed.vout <= s.voutMax;
    const isDefault = s.defaultOut && Math.abs(s.defaultOut.v - parsed.vout) < 0.01;
    if (inRange) { score += 3; reasons.push('输出 ' + parsed.vout + 'V 在可调范围 ' + s.voutMin + '-' + s.voutMax + 'V 内'); }
    if (isDefault) { score += 2; reasons.push('默认输出正是 ' + parsed.vout + 'V（无需改分压）'); }
    if (!inRange && !isDefault) { reasons.push('未确认能输出 ' + parsed.vout + 'V'); }
  }
  if (parsed.iout !== null && s.ioutMax !== null) {
    if (parsed.iout <= s.ioutMax) { score += 3; reasons.push('需要 ' + parsed.iout + 'A ≤ 额定 ' + s.ioutMax + 'A'); }
    else { score -= 4; reasons.push('需要 ' + parsed.iout + 'A 超过额定 ' + s.ioutMax + 'A'); }
  }
  for (const fn of parsed.functions) {
    if (String(item.description || '').includes(fn) || String(item.name || '').includes(fn)) { score += 2; reasons.push('功能命中：' + fn); }
  }
  return { score, reasons };
}

async function searchCbb(keyword, itemsOfPage) {
  let lastErr = null;
  for (let i = 0; i < 4; i++) {
    try { return (await eda.lib_Cbb.search(keyword, undefined, undefined, itemsOfPage)) || []; }
    catch (e) { lastErr = e; await sleep(1500); }
  }
  throw new Error('搜索「' + keyword + '」失败：' + ((lastErr && lastErr.message) || lastErr));
}

try {
  if (!NEED && !BROWSE && !Array.isArray(args.keywords)) {
    throw new Error('MISSING_ARG —— 给 need（自然语言需求），或 keywords 数组，或 browse:true 全库扫');
  }

  // ── 1. 关键词扩展 ─────────────────────────────────────────────
  phase = 'expand';
  const parsed = parseNeed(NEED);
  let keywords = [];
  if (Array.isArray(args.keywords) && args.keywords.length) {
    keywords = args.keywords.map(String);
  } else if (BROWSE) {
    keywords = [''];
  } else {
    for (const f of FUNCTION_WORDS) {
      if (f.hit.some((h) => NEED.toLowerCase().includes(h))) keywords.push(...f.kws);
    }
    // need 里没有功能词就直接用原文当关键词再兜一遍
    if (!keywords.length && NEED) keywords = [NEED];
  }
  keywords = Array.from(new Set(keywords)).slice(0, 8);

  // ── 2. 逐词扫描 + 去重 ────────────────────────────────────────
  phase = 'scan';
  const tried = [];
  const seen = new Map();
  for (const kw of keywords) {
    const list = await searchCbb(kw, PER_KW);
    tried.push({ keyword: kw || '(all)', hits: list.length });
    for (const it of list) {
      if (seen.has(it.uuid)) continue;
      const specs = parseSpecs(it.description);
      seen.set(it.uuid, {
        name: it.name,
        uuid: it.uuid,
        libraryUuid: it.libraryUuid,
        description: it.description || null,
        specs,
      });
    }
  }

  // ── 3. 打分排序 ───────────────────────────────────────────────
  phase = 'rank';
  const hits = Array.from(seen.values()).map((it) => {
    const { score, reasons } = scoreHit(it, parsed);
    const m = String(it.name || '').match(/^(C\d+)[-_](.+)$/);
    return {
      name: it.name,
      lcsc: m ? m[1] : null,
      mpn: m ? m[2] : it.name,
      uuid: it.uuid,
      libraryUuid: it.libraryUuid,
      score,
      reasons,
      specs: it.specs,
      description: it.description,
    };
  }).sort((a, b) => b.score - a.score).slice(0, LIMIT);

  // 全负分等于没找到：别让 agent 把"全是超范围"当成命中
  const allNegative = hits.length > 0 && hits.every((h) => h.score <= 0);
  const note = hits.length === 0
    ? '库内没有匹配候选 —— 按 SKILL 的阶段 B 去 web 检索（datasheet / 参考设计 / 开源工程）'
    : (allNegative
      ? '候选全部为负分（参数不符/功能不匹配）—— 视为未命中，按 SKILL 的阶段 B 去 web 检索'
      : null);

  return {
    ok: true,
    editorVersion,
    need: NEED || null,
    parsed,
    keywordsTried: tried,
    totalCandidates: seen.size,
    hits,
    note,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
