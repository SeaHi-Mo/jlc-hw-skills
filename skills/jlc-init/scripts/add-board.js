/**
 * jlc-init / add-board.js
 *
 * 在**已打开的工程**里新增一块板，并把这块新板及其原理图/PCB 按板名改名。
 * 只用于"加板"场景；建工程请用 create-project.js（那条路是改默认板，不是加板）。
 *
 * 用法（板名必须由调用方传入）：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/add-board.js \
 *     --args '{"name":"电源板"}' --timeout 180000
 *
 * 可选参数：
 *   dryRun=true   只读：返回当前工程的板列表，不做任何写操作
 *
 * 返回值（JSON）：
 *   { boardName, schName, pcbName, boardCountBefore, boardCountAfter, sheet, steps }
 *
 * 失败一律 throw，message 带 [phase] 前缀。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const BOARD = String(args.name || '').trim();
const DRY = args.dryRun === true;

if (!BOARD) {
  throw new Error('MISSING_ARG:name —— 必须通过 --args \'{"name":"板名"}\' 传入板名；脚本不会自取名');
}

let phase = 'precheck';
const steps = {};
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('t' + Math.random(), ms, r));
const waitTree = async (tries = 12) => {
  // waitForReady 一次可能返回 false（切云工程后尤其明显），重试且不抛；调用方按需判断
  for (let i = 0; i < tries; i++) {
    if (await eda.dmt_Project.waitForReady()) return true;
    await sleep(1000);
  }
  return false;
};
const openDoc = async (uuid) => {
  const tabId = await eda.dmt_EditorControl.openDocument(uuid);
  if (!tabId) throw new Error('openDocument 返回空: ' + uuid);
  if (!(await eda.dmt_EditorControl.waitForDocumentReady(tabId))) throw new Error('文档未就绪: ' + tabId);
  return tabId;
};
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

async function renameVerify(label, readName, renameFn, expect, rounds = 4) {
  const returns = [];
  for (let i = 1; i <= rounds; i++) {
    const cur = (await readName()) || '';
    if (same(cur, expect)) return { label, ok: true, rounds: i - 1, name: cur, returns };
    returns.push(await renameFn());
    await sleep(1200);
    await waitTree();
    const now = (await readName()) || '';
    if (same(now, expect)) return { label, ok: true, rounds: i, name: now, returns };
  }
  return { label, ok: false, name: (await readName()) || '', returns };
}

async function readSheet(pageUuid) {
  const page = await eda.dmt_Schematic.getSchematicPageInfo(pageUuid);
  const tb = (page && page.titleBlockData) || {};
  const pick = (k) => (tb[k] && tb[k].value !== undefined ? tb[k].value : null);
  return {
    name: page && page.name,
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
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (!cur || !cur.uuid) {
    throw new Error('当前没有打开的工程 —— 先 openProject，或用 create-project.js 建一个');
  }
  // 可选安全闸：调用方给出 projectUuid 时，必须与当前打开的工程一致
  if (args.projectUuid && cur.uuid !== args.projectUuid) {
    throw new Error('当前工程不是指定工程：期望 ' + args.projectUuid + '，实际 ' + cur.uuid + ' —— 已中止');
  }
  const before = (await eda.dmt_Board.getAllBoardsInfo()) || [];
  const pageOf = async (u) => {
    const info = await eda.dmt_Schematic.getSchematicInfo(u);
    const page = info && info.page && info.page[0];
    if (!page) throw new Error('原理图没有图页: ' + u);
    return page.uuid;
  };

  if (DRY) {
    return { dryRun: true, project: cur.friendlyName, boards: before.map((b) => b.name), plan: { board: BOARD } };
  }

  if (before.some((b) => same(b.name, BOARD))) {
    throw new Error('工程里已经有同名板：' + BOARD + ' —— 换一个名字，或先确认是否要重命名');
  }

  // ── 1. 无参建板：系统自动建一对原理图/PCB 并挂到新板下 ────────────
  phase = 'createBoard';
  const autoName = await eda.dmt_Board.createBoard();
  if (!autoName) throw new Error('createBoard 返回 undefined');
  await waitTree();
  steps.autoBoardName = autoName;

  const b = await (async () => {
    // 新板也异步落树：轮询直到 getBoardInfo 能返回带 schematic/pcb 的完整结构
    for (let i = 0; i < 10; i++) {
      const info = await eda.dmt_Board.getBoardInfo(autoName);
      if (info && info.schematic && info.pcb) return info;
      await sleep(1000);
      await eda.dmt_Project.waitForReady().catch(() => false);
    }
    return null;
  })();
  if (!b) throw new Error('新板结构等不到（schematic/pcb 为空或 getBoardInfo 返回空）');
  if (b && b.parentProjectUuid && b.parentProjectUuid !== cur.uuid) {
    throw new Error('新板不属于当前工程（parentProjectUuid=' + b.parentProjectUuid + '），已中止');
  }
  let schUuid = b && b.schematic && b.schematic.uuid;
  const pcbUuid = b && b.pcb && b.pcb.uuid;
  if (!schUuid || !pcbUuid) throw new Error('新板缺少原理图或 PCB（createBoard 无参未自动成对？）');

  // ── 2. 原理图改名（自动生成的件可能被硬拒 → 兜底重建）──────────────
  phase = 'renameSchematic';
  await openDoc(await pageOf(schUuid));
  let schResult = await renameVerify(
    'sch',
    async () => (await eda.dmt_Schematic.getSchematicInfo(schUuid)).name,
    () => eda.dmt_Schematic.modifySchematicName(schUuid, BOARD + '-SCH'),
    BOARD + '-SCH'
  );

  let fallbackUsed = false;
  if (!schResult.ok) {
    phase = 'fallbackSchematic';
    fallbackUsed = true;
    const oldSchUuid = schUuid;
    const newSchUuid = await eda.dmt_Schematic.createSchematic();
    if (!newSchUuid) throw new Error('createSchematic 返回 undefined');
    await waitTree();
    await openDoc(await pageOf(newSchUuid));
    schResult = await renameVerify(
      'sch',
      async () => (await eda.dmt_Schematic.getSchematicInfo(newSchUuid)).name,
      () => eda.dmt_Schematic.modifySchematicName(newSchUuid, BOARD + '-SCH'),
      BOARD + '-SCH'
    );
    if (!schResult.ok) throw new Error('自建原理图也未改名成功');
    schUuid = newSchUuid;
    await eda.dmt_Schematic.deleteSchematic(oldSchUuid).catch(() => false);
    await waitTree();
    await eda.dmt_Board.createBoard(schUuid);
    await waitTree();
  }
  steps.renameSchematic = schResult;

  // ── 3. PCB 改名 ────────────────────────────────────────────────
  phase = 'renamePcb';
  await openDoc(pcbUuid);
  const pcbResult = await renameVerify(
    'pcb',
    async () => (await eda.dmt_Pcb.getPcbInfo(pcbUuid)).name,
    () => eda.dmt_Pcb.modifyPcbName(pcbUuid, BOARD + '-PCB'),
    BOARD + '-PCB'
  );
  steps.renamePcb = pcbResult;
  if (!pcbResult.ok) throw new Error('PCB 改名未落地');

  // ── 4. 板改名（放最后）──────────────────────────────────────────
  phase = 'renameBoard';
  const mid = (await eda.dmt_Board.getAllBoardsInfo()) || [];
  const pending = mid.find((x) => !before.some((y) => same(y.name, x.name)));
  const oldBoardName = pending ? pending.name : autoName;
  const readBoardName = async () => {
    const got = await eda.dmt_Board.getBoardInfo(BOARD);
    return got ? got.name : null;
  };
  const boardResult = await renameVerify(
    'board', readBoardName, () => eda.dmt_Board.modifyBoardName(oldBoardName, BOARD), BOARD
  );
  steps.renameBoard = boardResult;
  if (!boardResult.ok) throw new Error('板改名未落地');

  // ── 5. 回读 + 图纸校验 ──────────────────────────────────────────
  phase = 'verify';
  await waitTree();
  const after = (await eda.dmt_Board.getAllBoardsInfo()) || [];
  if (after.length !== before.length + 1) {
    throw new Error('板数应为 ' + (before.length + 1) + '，实际 ' + after.length);
  }
  const fb = await eda.dmt_Board.getBoardInfo(BOARD);
  if (!fb) throw new Error('改名后的板查不到: ' + BOARD);
  const sheet = await readSheet(await pageOf(fb.schematic.uuid));

  if (sheet.symbol !== 'Sheet-Symbol_A4') throw new Error('图纸元件不是 Sheet-Symbol_A4，实际: ' + sheet.symbol);
  if (sheet.pageSize !== 'A4') throw new Error('图纸尺寸不是 A4，实际: ' + sheet.pageSize);
  if (String(sheet.border) !== '1') throw new Error('边框未启用，实际: ' + sheet.border);
  if (sheet.showTitleBlock !== true) throw new Error('明细表未显示');

  return {
    ok: true,
    editorVersion,
    boardName: fb.name,
    schName: fb.schematic && fb.schematic.name,
    pcbName: fb.pcb && fb.pcb.name,
    boardCountBefore: before.length,
    boardCountAfter: after.length,
    fallbackUsed,
    sheet,
    steps,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
