/**
 * jlc-init / add-page.js
 *
 * 在**同一原理图**下新建一个图页，并按用户给的名字命名（多图页工程：一页一个电路模块）。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/add-page.js \
 *     --args '{"name":"P2-电源","module":"电源"}' --timeout 120000
 *
 * 参数：
 *   name          图页名，必填（由 ask 问用户得到；不要自己编）
 *   module        该图页负责的电路模块（可选，仅用于回显与缺省命名）
 *   schematicUuid 目标原理图 UUID；省略时要求工程里恰好 1 个原理图
 *   dryRun=true   只读：返回当前原理图的图页列表，不新建
 *
 * 返回：{ ok, pageUuid, pageName, pageCount, pages, sheet, editorVersion }
 * 失败一律 throw，message 带 [phase] 前缀。
 *
 * 禁止：copyProject、eda.sys_Dialog.*（模态框会卡住 invoke）。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const DRY = args.dryRun === true;

let phase = 'init';
const steps = {};
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('t' + Math.random(), ms, r));
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const waitTree = async (tries = 12) => {
  for (let i = 0; i < tries; i++) {
    if (await eda.dmt_Project.waitForReady()) return true;
    await sleep(1000);
  }
  return false;
};

async function readSheet(pageUuid) {
  const page = await eda.dmt_Schematic.getSchematicPageInfo(pageUuid);
  const tb = (page && page.titleBlockData) || {};
  const pick = (k) => (tb[k] && tb[k].value !== undefined ? tb[k].value : null);
  return {
    name: page && page.name,
    parentSchematicUuid: page && page.parentSchematicUuid,
    symbol: pick('Symbol'),
    pageSize: pick('Page Size'),
    border: pick('Border'),
    showTitleBlock: page ? page.showTitleBlock : null,
  };
}

// ── 依赖自检：唯一的运行时依赖是桌面客户端本身（版本门槛），缺失/过低给出下载指引 ──
function preflight() {
  const MIN = '4.1.83';   // Source API 门槛；推荐 4.1.118+
  if (typeof eda === "undefined" || !eda.sys_Environment) {
    throw new Error('不在编辑器环境里 —— 必须通过 lceda-pro invoke 在桌面客户端中执行');
  }
  if (!eda.sys_Environment.isClient()) {
    throw new Error('当前不是桌面客户端（浏览器版不支持 CLI / Source API）。请安装桌面客户端：https://lceda.cn/page/download');
  }
  const v = String(eda.sys_Environment.getEditorCurrentVersion() || "");
  const cmp = (a, b) => {
    const pa = a.split(/[.\-+]/).map((n) => parseInt(n, 10) || 0);
    const pb = b.split(/[.\-+]/).map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
    return 0;
  };
  if (cmp(v, MIN) < 0) {
    throw new Error('客户端版本过低：当前 ' + v + '，至少需要 ' + MIN + '（推荐 4.1.118+）。请升级：https://lceda.cn/page/download');
  }
  return v;
}
const editorVersion = preflight();

try {
  phase = 'project';
  const proj = await eda.dmt_Project.getCurrentProjectInfo();
  if (!proj || !proj.uuid) {
    throw new Error('当前没有打开的工程 —— 先打开工程，或用 create-project.js 建一个');
  }

  // ── 1. 定位目标原理图 ───────────────────────────────────────────
  phase = 'schematic';
  const schematics = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
  let schUuid = args.schematicUuid ? String(args.schematicUuid).trim() : null;
  if (!schUuid) {
    if (schematics.length !== 1) {
      throw new Error('工程里有 ' + schematics.length + ' 个原理图，必须用 --args 指定 schematicUuid（可选：' +
        schematics.map((s) => s.name + '=' + s.uuid).join(', ') + '）');
    }
    schUuid = schematics[0].uuid;
  }
  const schInfo = await eda.dmt_Schematic.getSchematicInfo(schUuid);
  if (!schInfo) throw new Error('原理图不存在: ' + schUuid);
  steps.schematic = { uuid: schUuid, name: schInfo.name };

  const listPages = async () =>
    ((await eda.dmt_Schematic.getAllSchematicPagesInfo()) || []).filter((p) => p.parentSchematicUuid === schUuid);
  let pages = await listPages();

  // ── 2. 缺省命名：只给了 module 就派生 P<n>-<module> ───────────────
  let NAME = args.name ? String(args.name).trim() : '';
  if (!NAME && args.module) NAME = 'P' + (pages.length + 1) + '-' + String(args.module).trim();
  if (!NAME) throw new Error('MISSING_ARG:name —— 必须通过 --args 传图页名（由 ask 问用户得到，脚本不自取名）');

  if (DRY) {
    return {
      dryRun: true,
      schematic: { uuid: schUuid, name: schInfo.name },
      pages: pages.map((p) => p.name),
      plan: { pageName: NAME, module: args.module || null },
      editorVersion,
    };
  }

  // ── 3. 重名检查 ────────────────────────────────────────────────
  if (pages.some((p) => same(p.name, NAME))) {
    throw new Error('同一原理图下已有同名图页：' + NAME + '（现有：' + pages.map((p) => p.name).join(', ') + '）');
  }
  const countBefore = pages.length;

  // ── 4. 建页 ───────────────────────────────────────────────────
  phase = 'createPage';
  const pageUuid = await eda.dmt_Schematic.createSchematicPage(schUuid);
  if (!pageUuid) throw new Error('createSchematicPage 返回 undefined');
  steps.createPage = pageUuid;
  await waitTree();

  // 异步入树：轮询等它出现
  phase = 'awaitPage';
  let seen = null;
  for (let i = 0; i < 10; i++) {
    pages = await listPages();
    seen = pages.find((p) => p.uuid === pageUuid) || null;
    if (seen) break;
    await sleep(1000);
    await waitTree();
  }
  if (!seen) throw new Error('新建的图页没有出现在工程树里（uuid=' + pageUuid + '）');

  // ── 5. 改名 + 回读校验（返回值不可信，只认读回）──────────────────
  phase = 'renamePage';
  const readName = async () => {
    const info = await eda.dmt_Schematic.getSchematicPageInfo(pageUuid);
    return info ? info.name : null;
  };
  let renamed = { ok: false, rounds: 0, name: await readName(), returns: [] };
  const returns = [];
  for (let i = 1; i <= 4; i++) {
    if (same(await readName(), NAME)) { renamed = { ok: true, rounds: i - 1, name: await readName(), returns }; break; }
    returns.push(await eda.dmt_Schematic.modifySchematicPageName(pageUuid, NAME));
    await sleep(1200);
    await waitTree();
    if (same(await readName(), NAME)) { renamed = { ok: true, rounds: i, name: await readName(), returns }; break; }
  }
  steps.renamePage = renamed;
  if (!renamed.ok) throw new Error('图页改名未落地（回读仍为 ' + renamed.name + '）');

  // ── 6. 校验图纸 + 归属 ─────────────────────────────────────────
  phase = 'verify';
  await waitTree();
  const sheet = await readSheet(pageUuid);
  const pagesAfter = await listPages();

  if (sheet.parentSchematicUuid !== schUuid) throw new Error('图页归属不对：' + sheet.parentSchematicUuid);
  if (sheet.symbol !== 'Sheet-Symbol_A4') throw new Error('图纸元件不是 Sheet-Symbol_A4，实际: ' + sheet.symbol);
  if (sheet.pageSize !== 'A4') throw new Error('图纸尺寸不是 A4，实际: ' + sheet.pageSize);
  if (String(sheet.border) !== '1') throw new Error('边框未启用，实际: ' + sheet.border);
  if (sheet.showTitleBlock !== true) throw new Error('明细表未显示');
  if (pagesAfter.length !== countBefore + 1) {
    throw new Error('图页数应 +1：改前 ' + countBefore + '，改后 ' + pagesAfter.length);
  }

  return {
    ok: true,
    editorVersion,
    schematic: { uuid: schUuid, name: schInfo.name },
    pageUuid,
    pageName: sheet.name,
    module: args.module || null,
    pageCount: pagesAfter.length,
    pages: pagesAfter.map((p) => p.name),
    sheet,
    steps,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
