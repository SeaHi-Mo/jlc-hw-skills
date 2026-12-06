/**
 * jlc-init / check-project.js
 *
 * 只读体检：确认「工程 / 板 / 原理图 / PCB / 图页」是否都创建成功、命名是否正确、图纸设置是否合规。
 * 不做任何改名、不建不删——可以在任何阶段反复跑。
 *
 * 用法：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/check-project.js \
 *     --args '{"expectName":"电源模块 V2"}'                     # 检查当前工程
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/check-project.js \
 *     --args '{"projectUuid":"<uuid>","expectName":"…"}'       # 先切到该工程再检查（会 openProject）
 *
 * 参数：
 *   expectName    期望的工程名/板名（省略则用当前工程名）
 *   projectUuid   可选：目标工程；与当前不同时会 openProject 过去（带切换校验）
 *   boards        期望板数，默认 1
 *
 * 返回：{ ok, project, board, sheet, checks: [{ id, ok, expected, actual, note }], failures }
 *   —— ok 为 false 时照样返回完整报告（不 throw），失败项在 failures 里。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const EXPECT = args.expectName ? String(args.expectName).trim() : null;
const TARGET_UUID = args.projectUuid ? String(args.projectUuid).trim() : null;
const EXPECT_BOARDS = Number.isFinite(Number(args.boards)) ? Number(args.boards) : 1;

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const checks = [];
const add = (id, ok, expected, actual, note) => {
  checks.push({ id, ok: !!ok, expected, actual, note: note || null });
};

let phase = 'init';
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('t' + Math.random(), ms, r));
const waitTree = async (tries = 12) => {
  // waitForReady 一次可能返回 false（切云工程后尤其明显），重试且不抛；调用方按需判断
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
    symbol: pick('Symbol'),
    pageSize: pick('Page Size'),
    border: pick('Border'),
    width: pick('Width'),
    height: pick('Height'),
    xRegions: pick('X Region Count'),
    yRegions: pick('Y Region Count'),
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
  // ── 0. 会话里必须有一个打开的工程（给了 projectUuid 就先切过去）──────
  phase = 'project';
  let proj = await eda.dmt_Project.getCurrentProjectInfo();

  if (TARGET_UUID && (!proj || proj.uuid !== TARGET_UUID)) {
    phase = 'openProject';
    // 说明：CLI 新开的会话里 openProject 云端工程常常拿不到当前工程（返回 undefined），
    // 所以这里只在显式 openTarget:true 时尝试切换，默认要求用户先把工程打开。
    if (args.openTarget !== true) {
      throw new Error(
        '当前打开的工程不是目标工程（当前：' + (proj && proj.friendlyName) + '）。' +
        '请先在客户端打开目标工程再体检；确实要让脚本切过去，加参数 openTarget:true'
      );
    }
    await eda.dmt_Project.openProject(TARGET_UUID);
    for (let i = 0; i < 15; i++) {
      await sleep(1000);
      const p = await eda.dmt_Project.getCurrentProjectInfo();
      if (p && p.uuid === TARGET_UUID) { proj = p; break; }
      if (p) { proj = p; }
    }
    if (!proj || proj.uuid !== TARGET_UUID) {
      throw new Error('工程切换失败：期望 ' + TARGET_UUID + '，当前 ' + (proj && proj.uuid));
    }
    phase = 'project';
  }

  if (!proj || !proj.uuid) {
    throw new Error('当前没有打开的工程 —— 先在客户端打开一个工程，或用 create-project.js 建一个');
  }

  const NAME = EXPECT || (proj.friendlyName || '');
  add('project.exists', true, '有打开的工程', proj.friendlyName);
  if (EXPECT) {
    add('project.nameMatches', same(proj.friendlyName, EXPECT), EXPECT, proj.friendlyName);
  }

  // ── 1. 板：数量 / 归属 / 命名 ──────────────────────────────────
  phase = 'boards';
  let boards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
  // 新建的板是异步入树的：数量不足时给一次补偿等待
  for (let i = 0; i < 6 && boards.length < EXPECT_BOARDS; i++) {
    await sleep(1000);
    await waitTree();
    boards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
  }
  add('boards.count', boards.length === EXPECT_BOARDS, String(EXPECT_BOARDS), String(boards.length),
    boards.length === EXPECT_BOARDS ? null : '板数不符：可能有残留板，或新建的板还没入树（可稍后重跑）');

  const board = boards.find((b) => same(b.name, NAME)) || boards[0] || null;
  add('board.exists', !!board, '一块板', board ? board.name : null);
  if (board) {
    add('board.name', same(board.name, NAME), NAME, board.name);
    add('board.belongsToProject', board.parentProjectUuid === proj.uuid, proj.uuid, board.parentProjectUuid);

    const sch = board.schematic || null;
    const pcb = board.pcb || null;
    add('schematic.exists', !!sch, '板下有原理图', sch ? sch.name : null);
    add('pcb.exists', !!pcb, '板下有 PCB', pcb ? pcb.name : null);

    if (sch) {
      add('schematic.name', same(sch.name, NAME + '-SCH'), NAME + '-SCH', sch.name);
      const pages = sch.page || [];
      add('schematic.pages', pages.length >= 1, '>=1 个图页', String(pages.length));

      if (pages.length) {
        phase = 'sheet';
        const pageUuid = pages[0].uuid;
        const sheet = await readSheet(pageUuid);
        add('sheet.symbol', sheet.symbol === 'Sheet-Symbol_A4', 'Sheet-Symbol_A4', sheet.symbol);
        add('sheet.pageSize', sheet.pageSize === 'A4', 'A4', sheet.pageSize);
        add('sheet.border', String(sheet.border) === '1', '1（边框启用）', String(sheet.border));
        add('sheet.titleBlockShown', sheet.showTitleBlock === true, 'true（明细表显示）', String(sheet.showTitleBlock));
        add('sheet.size', sheet.width === 1170 && sheet.height === 825, '1170x825', sheet.width + 'x' + sheet.height,
          'A4 的理论尺寸，10mil 单位');
        add('sheet.regions', sheet.xRegions === 6 && sheet.yRegions === 4, '6x4 分区', sheet.xRegions + 'x' + sheet.yRegions);

        // 所有图页（多图页工程每页一个模块）都必须合规
        const bad = [];
        for (const p of pages) {
          const s = p.uuid === pageUuid ? sheet : await readSheet(p.uuid);
          if (s.symbol !== 'Sheet-Symbol_A4' || s.pageSize !== 'A4' || String(s.border) !== '1' || s.showTitleBlock !== true) {
            bad.push(p.name);
          }
        }
        add('sheets.allPagesCompliant', bad.length === 0, '所有图页均为 A4 + 边框 + 明细表', bad.length ? bad.join(', ') : 'all');

        // ── 3. 残留文档：板上文档之外不该还有原理图/PCB ──────────────
        phase = 'strays';
        const allSch = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
        const allPcb = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
        const extraSch = allSch.filter((s) => !boards.some((b) => b.schematic && b.schematic.uuid === s.uuid));
        const extraPcb = allPcb.filter((p) => !boards.some((b) => b.pcb && b.pcb.uuid === p.uuid));
        add('docs.noStraySchematic', extraSch.length === 0, '0 个游离原理图',
          extraSch.length ? extraSch.map((s) => s.name).join(', ') : '0');
        add('docs.noStrayPcb', extraPcb.length === 0, '0 个游离 PCB',
          extraPcb.length ? extraPcb.map((p) => p.name).join(', ') : '0');

        const failures = checks.filter((c) => !c.ok).map((c) => c.id);
        return {
          editorVersion,
          ok: failures.length === 0,
          project: { uuid: proj.uuid, friendlyName: proj.friendlyName },
          board: { name: board.name, schematic: sch.name, pcb: pcb ? pcb.name : null },
          sheet,
          checks,
          failures,
        };
      }
    }
  }

  phase = 'summary';
  const failures = checks.filter((c) => !c.ok).map((c) => c.id);
  return {
    editorVersion,
    ok: failures.length === 0,
    project: { uuid: proj.uuid, friendlyName: proj.friendlyName },
    board: board ? { name: board.name, schematic: board.schematic && board.schematic.name, pcb: board.pcb && board.pcb.name } : null,
    sheet: null,
    checks,
    failures,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
