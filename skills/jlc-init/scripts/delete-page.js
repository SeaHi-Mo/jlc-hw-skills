/**
 * jlc-init / delete-page.js
 *
 * 删除**一个**原理图图页（原理图本身保留）。
 *
 * ⚠️ 不可逆。脚本强制要求调用方先确认：
 *   必须传 confirmed:true —— 它只能来自「用 ask 工具问过用户并得到明确同意」。
 *   没有这个标志，脚本直接拒绝执行（NEED_CONFIRM），不会删任何东西。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/delete-page.js \
 *     --args '{"name":"P2-电源","confirmed":true}' --timeout 120000
 *
 * 参数：
 *   name 或 pageUuid  要删的图页（二选一）
 *   schematicUuid     目标原理图；省略时要求工程里恰好 1 个原理图
 *   confirmed         **必须为 true**，且必须来自用户的明确确认
 *   dryRun=true       只读：列出图页（删除前先跑一次给用户看）
 *
 * 守卫：
 *   - 缺 confirmed → 拒绝
 *   - 只剩 1 个图页 → 拒绝（原理图至少要有一页）
 *   - 定向到别处（重名/找不到）→ 报错并列出可选页
 *
 * 返回：{ ok, deleted: {uuid,name}, pageCount, pages, editorVersion }
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const DRY = args.dryRun === true;
const CONFIRMED = args.confirmed === true;
const WANT_NAME = args.name ? String(args.name).trim() : '';
const WANT_UUID = args.pageUuid ? String(args.pageUuid).trim() : '';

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

// ── 依赖自检 ──────────────────────────────────────────────────────
function preflight() {
  const MIN = '4.1.83';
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
  if (!proj || !proj.uuid) throw new Error('当前没有打开的工程 —— 先打开工程');

  // ── 1. 定位原理图 ─────────────────────────────────────────────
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

  const listPages = async () =>
    ((await eda.dmt_Schematic.getAllSchematicPagesInfo()) || []).filter((p) => p.parentSchematicUuid === schUuid);
  let pages = await listPages();
  const names = pages.map((p) => p.name);

  // ── 2. 定位要删的页 ───────────────────────────────────────────
  phase = 'locate';
  let target = null;
  if (WANT_UUID) {
    target = pages.find((p) => p.uuid === WANT_UUID) || null;
  } else if (WANT_NAME) {
    const hits = pages.filter((p) => same(p.name, WANT_NAME));
    if (hits.length > 1) throw new Error('有多个同名图页，请改用 pageUuid：' + hits.map((p) => p.uuid).join(', '));
    target = hits[0] || null;
  } else {
    throw new Error('MISSING_ARG:name/pageUuid —— 必须指定要删的图页（由 ask 问用户得到）');
  }

  if (DRY) {
    return {
      dryRun: true,
      schematic: { uuid: schUuid, name: schInfo.name },
      pages: names,
      target: target ? { uuid: target.uuid, name: target.name } : null,
      canDelete: pages.length > 1,
      needsConfirm: true,
      editorVersion,
    };
  }

  if (!target) {
    throw new Error('找不到该图页：' + (WANT_NAME || WANT_UUID) + '（现有：' + names.join(', ') + '）');
  }

  // ── 3. 双重守卫 ───────────────────────────────────────────────
  if (!CONFIRMED) {
    throw new Error(
      'NEED_CONFIRM —— 删除图页不可逆，必须先用 ask 工具向用户确认，再带 confirmed:true 调用。' +
      '目标：' + target.name + '（本次未删除任何东西）'
    );
  }
  if (pages.length <= 1) {
    throw new Error('只剩 1 个图页，不能删（原理图至少要有一页）：' + names.join(', '));
  }

  // ── 4. 删除 + 回读确认 ────────────────────────────────────────
  phase = 'deletePage';
  const countBefore = pages.length;
  const deletedReturn = await eda.dmt_Schematic.deleteSchematicPage(target.uuid);
  steps.deleteReturn = deletedReturn;   // 返回值不可信，只做记录
  await waitTree();

  phase = 'verify';
  let gone = false;
  let after = [];
  for (let i = 0; i < 10; i++) {
    after = await listPages();
    gone = !after.some((p) => p.uuid === target.uuid);
    if (gone) break;
    await sleep(1000);
    await waitTree();
  }
  if (!gone) throw new Error('删除未生效：图页仍在（' + target.name + '）');
  if (after.length !== countBefore - 1) {
    throw new Error('图页数应 -1：删前 ' + countBefore + '，删后 ' + after.length);
  }

  return {
    ok: true,
    editorVersion,
    schematic: { uuid: schUuid, name: schInfo.name },
    deleted: { uuid: target.uuid, name: target.name },
    pageCount: after.length,
    pages: after.map((p) => p.name),
    steps,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
