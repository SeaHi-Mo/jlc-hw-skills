/**
 * jlc-ref / preview-cbb.js
 *
 * 把库内复用模块（CBB）落进**当前已打开的工程**的第一个图页，再截一张 PNG —— 只给用户肉眼看。
 *
 * ⚠️ 两条硬约束：
 *   1. **本脚本不创建工程、不切换工程**。没有打开的工程就直接报错，请用户自己开一个（或干脆不预览）。
 *   2. **落图是写操作**：必须显式传 `confirmWrite:true`（只能来自用户"我要看这张图"的明确同意）。
 *
 * 用法：
 *   # 第一步：确认（不写任何东西）
 *   --args '{"keyword":"降压","dryRun":true}'
 *
 *   # 第二步：用户同意后，落到当前工程页并截图
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/preview-cbb.js \
 *     --args '{"keyword":"降压","out":"D:/path/ref-preview.png","confirmWrite":true}' --timeout 180000
 *
 * 参数：
 *   keyword        搜索关键字（取第 1 条；也可用 lcsc / cbbUuid）
 *   lcsc           立创 C 编号（在命中里精确挑）
 *   cbbUuid        直接指定模块 uuid（配合 libraryUuid）
 *   libraryUuid    cbbUuid 所属库
 *   x, y           放置坐标，默认 200, 200（单位 10mil）
 *   out            PNG 输出绝对路径，落图模式必填
 *   confirmWrite   **必须为 true** 才会落图；否则只返回解析结果
 *   dryRun=true    只解析：返回命中的模块、目标页与坐标，不写
 *
 * 实测链路（客户端 4.1.126）：
 *   lib_Cbb.search → lib_Cbb.get → boards[0].schematic 当图页引用
 *   → sch_PrimitiveComponent.placeCbbSchematicPage → zoomToAllPrimitives
 *   → getCurrentRenderedAreaImage → sys_FileSystem.saveFileToFileSystem
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const DRY = args.dryRun === true;
const KEYWORD = args.keyword ? String(args.keyword).trim() : (args.lcsc ? String(args.lcsc).trim() : '');
const X = Number.isFinite(Number(args.x)) ? Number(args.x) : 200;
const Y = Number.isFinite(Number(args.y)) ? Number(args.y) : 200;
const OUT = args.out ? String(args.out).trim() : '';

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

async function searchCbb(keyword) {
  let lastErr = null;
  for (let i = 0; i < 4; i++) {
    try {
      return (await eda.lib_Cbb.search(keyword, undefined, undefined, 5)) || [];
    } catch (e) { lastErr = e; await sleep(1500); }
  }
  throw new Error('CBB 搜索失败（重试 4 次）：' + ((lastErr && lastErr.message) || lastErr));
}

try {
  // 参数校验放在最前，避免把参数错误标到 [project] 阶段
  phase = 'args';
  if (!DRY && !OUT) throw new Error('MISSING_ARG:out —— 截图模式必须给 PNG 输出绝对路径（或 dryRun:true 只看不动）');

  // ── 1. 定位模块 ────────────────────────────────────────────────
  phase = 'locateCbb';
  let cbb = null;
  if (args.cbbUuid) {
    cbb = { uuid: String(args.cbbUuid).trim(), libraryUuid: args.libraryUuid ? String(args.libraryUuid) : undefined, name: null };
  } else {
    if (!KEYWORD) throw new Error('MISSING_ARG —— 给 keyword / lcsc / cbbUuid 之一');
    const hits = await searchCbb(KEYWORD);
    if (!hits.length) throw new Error('库内没有匹配「' + KEYWORD + '」的复用模块（可改用 web 检索，见 SKILL 阶段 B）');
    cbb = hits[0];
  }

  phase = 'cbbDetail';
  const detail = await eda.lib_Cbb.get(cbb.uuid, cbb.libraryUuid);
  if (!detail) throw new Error('取不到模块详情：' + cbb.uuid);
  const libUuid = detail.libraryUuid || cbb.libraryUuid;
  const board = (detail.boards || [])[0];
  if (!board || !board.schematic) throw new Error('模块里没有可放置的原理图（boards[0].schematic 为空）');
  // 实测：把 boards[0].schematic 当作 placeCbbSchematicPage 的图页引用即可成功
  const pageRef = board.schematic;

  const info = {
    name: detail.name || cbb.name,
    cbbUuid: cbb.uuid,
    libraryUuid: libUuid,
    boardName: board.name,
    pageRef,
    description: detail.description || null,
  };

  // ── 2. 目标工程与图页 ─────────────────────────────────────────
  phase = 'project';
  const proj = await eda.dmt_Project.getCurrentProjectInfo();
  if (!proj || !proj.uuid) {
    throw new Error('当前没有打开的工程 —— 本脚本**不创建工程**。要预览请先在客户端打开一个工程（或干脆不预览，用 read-cbb 读数据）');
  }
  const schs = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
  if (!schs.length) throw new Error('当前工程没有原理图');
  const pages = ((await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [])
    .filter((p) => p.parentSchematicUuid === schs[0].uuid);
  if (!pages.length) throw new Error('当前原理图没有图页');
  const target = { project: proj.friendlyName, schematic: schs[0].name, page: pages[0].name, pageUuid: pages[0].uuid };

  if (DRY) {
    return { dryRun: true, editorVersion, cbb: info, target, plan: { x: X, y: Y } };
  }

  // 写操作需要用户明确同意；没有就只回解析结果，不动工程
  if (args.confirmWrite !== true) {
    return {
      ok: false,
      needConfirm: true,
      editorVersion,
      cbb: info,
      target,
      plan: { x: X, y: Y },
      note: '落图会写进当前工程的第一页。要给用户看这张图，先问用户确认，再用 confirmWrite:true 重跑；' +
            '只是想知道电路长什么样，用 read-cbb 读数据即可，不必截图。',
    };
  }

  // ── 3. 落图 ───────────────────────────────────────────────────
  phase = 'place';
  const tabId = await eda.dmt_EditorControl.openDocument(target.pageUuid);
  if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId))) {
    throw new Error('目标图页没打开成功');
  }
  const placed = await eda.sch_PrimitiveComponent.placeCbbSchematicPage(
    { libraryUuid: libUuid, cbbUuid: cbb.uuid, uuid: pageRef }, X, Y
  );
  if (!placed) throw new Error('placeCbbSchematicPage 返回 false');
  await sleep(2000);

  // ── 4. 截图 ───────────────────────────────────────────────────
  phase = 'screenshot';
  try { await eda.dmt_EditorControl.zoomToAllPrimitives(); } catch (e) { /* 有就缩，没有不致命 */ }
  await sleep(2500);
  const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tabId);
  if (!img) throw new Error('截图为空');
  const saved = await eda.sys_FileSystem.saveFileToFileSystem(OUT, img, undefined, true);
  if (!saved) throw new Error('图片保存失败：' + OUT);

  let componentCount = null;
  try { componentCount = (await eda.sch_PrimitiveComponent.getAll()).length; } catch (e) { /* 忽略 */ }

  return {
    ok: true,
    editorVersion,
    cbb: info,
    target,
    placed: true,
    image: { path: OUT, size: img.size, type: img.type },
    componentCount,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
