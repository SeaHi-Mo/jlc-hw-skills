/**
 * jlc-ref / preview-cbb.js
 *
 * 把库内复用模块（CBB）落进当前工程的第一个图页，再截一张 PNG —— 用来「看一眼参考电路长什么样」。
 *
 * 用法（写操作，会在当前工程的第一页放置电路并截图）：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/preview-cbb.js \
 *     --args '{"keyword":"降压","out":"D:/path/ref-preview.png"}' --timeout 180000
 *
 * 参数：
 *   keyword        搜索关键字（取第 1 条；也可用 lcsc 或 cbbUuid）
 *   lcsc           立创 C 编号，等价于按编号搜
 *   cbbUuid        直接指定模块 uuid（配合 libraryUuid）
 *   libraryUuid    cbbUuid 所属库（可省略则搜出来后自动取）
 *   x, y           放置坐标，默认 200, 200（单位 10mil）
 *   out            PNG 输出绝对路径，**截图模式必填**
 *   dryRun=true    只解析不做任何写入：返回命中的模块、图页引用与将放置的坐标
 *   requireMatch   true 时，没有搜索结果直接报错（默认：报错）
 *
 * 实测链路（客户端 4.1.126）：
 *   lib_Cbb.search → lib_Cbb.get → boards[0].schematic 当图页引用
 *   → sch_PrimitiveComponent.placeCbbSchematicPage → zoomToAllPrimitives
 *   → getCurrentRenderedAreaImage → sys_FileSystem.saveFileToFileSystem
 *
 * 注意：落图是**写操作**，只在一次性/预览工程里用，别对着真实设计跑。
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
  if (!proj || !proj.uuid) throw new Error('当前没有打开的工程 —— 预览请先建一个一次性工程（jlc-init 的 create-project.js）');
  const schs = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
  if (!schs.length) throw new Error('当前工程没有原理图');
  const pages = ((await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [])
    .filter((p) => p.parentSchematicUuid === schs[0].uuid);
  if (!pages.length) throw new Error('当前原理图没有图页');
  const target = { project: proj.friendlyName, schematic: schs[0].name, page: pages[0].name, pageUuid: pages[0].uuid };

  if (DRY) {
    return { dryRun: true, editorVersion, cbb: info, target, plan: { x: X, y: Y } };
  }

  if (!OUT) throw new Error('MISSING_ARG:out —— 截图模式必须给 PNG 输出绝对路径（或用 dryRun:true 只看不动）');
  if (args.requireMatch === false) { /* 无意义，保留兼容 */ }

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
