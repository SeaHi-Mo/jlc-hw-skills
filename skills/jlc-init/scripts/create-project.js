/**
 * jlc-init / create-project.js
 *
 * 新建嘉立创EDA（EasyEDA Pro）工程，并把「默认板 / 原理图 / PCB」改成按工程名派生的名字。
 *
 * 用法（工程名必须由调用方传入，脚本自己不起名）：
 *   lceda-pro invoke --session <id> --code-file <skill>/scripts/create-project.js \
 *     --args '{"name":"电源模块 V2"}' --timeout 180000
 *
 * 可选参数：
 *   dryRun=true   只读检查：不开工程、不写任何东西，返回将要执行的动作与当前状态
 *
 * 返回值（JSON）：
 *   { projectUuid, boardCount, boardName, schName, pcbName, fallbackUsed,
 *     sheet: { name, symbol, pageSize, border, showTitleBlock }, steps }
 *
 * 失败一律 throw，message 带 [phase] 前缀，便于定位。
 * 禁止：copyProject（会弹「工程另存为」模态框）、eda.sys_Dialog.*（模态框会卡住 invoke）。
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const NAME = String(args.name || '').trim();
const DRY = args.dryRun === true;

if (!NAME) {
  throw new Error('MISSING_ARG:name —— 必须通过 --args \'{"name":"工程名"}\' 传入工程名；脚本不会自取名');
}

let phase = 'init';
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

/**
 * 改名 + 回读校验。改名接口的返回值不可信（实测：返回 true 但名字没变），
 * 唯一判据是读回的名字。每轮：读 → 不一致则改 → 等 1.2s → waitForReady → 再读。
 */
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
  // ── dryRun：只读 ────────────────────────────────────────────────
  if (DRY) {
    phase = 'dryRun';
    const cur = await eda.dmt_Project.getCurrentProjectInfo();
    const boards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
    const first = boards.length ? await eda.dmt_Board.getBoardInfo(boards[0].name) : null;
    const pageUuid = first && first.schematic && first.schematic.page && first.schematic.page[0]
      ? first.schematic.page[0].uuid : null;
    return {
      dryRun: true,
      plan: { name: NAME, schema: [NAME, NAME + '-SCH', NAME + '-PCB'] },
      currentProject: cur ? cur.friendlyName : null,
      currentBoards: boards.map((b) => b.name),
      sampleSheet: pageUuid ? await readSheet(pageUuid) : null,
    };
  }

  // ── 1. 建工程并打开 ─────────────────────────────────────────────
  phase = 'createProject';
  const projectUuid = await eda.dmt_Project.createProject(NAME);
  if (!projectUuid) throw new Error('createProject 返回 undefined');
  steps.createProject = projectUuid;

  phase = 'openProject';
  await eda.dmt_Project.openProject(projectUuid);
  await waitTree();

  // ⚠️ 安全闸：文档类 API 作用于「当前打开的工程」，不是 createProject 返回的 UUID。
  // openProject 若没真正切过去，后面的改名会落在**别人正在打开的工程**上（真实事故）。
  const curProj = await eda.dmt_Project.getCurrentProjectInfo();
  if (!curProj || curProj.uuid !== projectUuid) {
    throw new Error(
      '工程未切换成功：期望 ' + projectUuid + '，当前是 ' +
      (curProj ? curProj.friendlyName + '(' + curProj.uuid + ')' : '未知') +
      ' —— 已中止，未做任何改名'
    );
  }

  // ── 2. 枚举默认板（预期恰好 1 块）────────────────────────────────
  // 工程树是异步填充的：createProject 返回时树里可能还没有板，必须轮询等它出现。
  phase = 'enumerateBoard';
  let boards0 = [];
  for (let i = 0; i < 10; i++) {
    boards0 = (await eda.dmt_Board.getAllBoardsInfo()) || [];
    if (boards0.length >= 1) break;
    await sleep(1000);
    await eda.dmt_Project.waitForReady().catch(() => false);
  }
  if (boards0.length === 0) {
    throw new Error('等了约 10 秒仍没有默认板 —— 新工程可能尚未初始化，稍后重试或人工确认');
  }
  if (boards0.length !== 1) {
    throw new Error('预期 1 块默认板，实际 ' + boards0.length + ' 块 —— 停下，不要自动增删');
  }
  const board0 = await eda.dmt_Board.getBoardInfo(boards0[0].name);
  if (board0.parentProjectUuid && board0.parentProjectUuid !== projectUuid) {
    throw new Error('默认板不属于新工程（parentProjectUuid=' + board0.parentProjectUuid + '），已中止');
  }
  let schUuid = board0.schematic && board0.schematic.uuid;
  const pcbUuid = board0.pcb && board0.pcb.uuid;
  if (!schUuid || !pcbUuid) throw new Error('默认板缺少原理图或 PCB');
  steps.defaultBoard = { name: board0.name, schUuid, pcbUuid };

  const pageOf = async (u) => {
    const info = await eda.dmt_Schematic.getSchematicInfo(u);
    const page = info && info.page && info.page[0];
    if (!page) throw new Error('原理图没有图页: ' + u);
    return page.uuid;
  };

  // ── 3. 原理图改名（自动生成的件可能被硬拒 → 兜底重建）──────────────
  phase = 'renameSchematic';
  await openDoc(await pageOf(schUuid));
  let schResult = await renameVerify(
    'sch',
    async () => (await eda.dmt_Schematic.getSchematicInfo(schUuid)).name,
    () => eda.dmt_Schematic.modifySchematicName(schUuid, NAME + '-SCH'),
    NAME + '-SCH'
  );

  let fallbackUsed = false;
  if (!schResult.ok) {
    // 兜底：自建原理图（第 1 轮即可改名）→ 删旧 → 重新绑板（PCB 迁移，空壳板消失）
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
      () => eda.dmt_Schematic.modifySchematicName(newSchUuid, NAME + '-SCH'),
      NAME + '-SCH'
    );
    if (!schResult.ok) throw new Error('自建原理图也未改名成功');
    schUuid = newSchUuid;
    await eda.dmt_Schematic.deleteSchematic(oldSchUuid).catch(() => false);
    await waitTree();
    await eda.dmt_Board.createBoard(schUuid);
    await waitTree();
  }
  steps.renameSchematic = schResult;
  steps.fallbackUsed = fallbackUsed;

  // ── 4. PCB 改名（返回值不可信，靠回读）───────────────────────────
  phase = 'renamePcb';
  await openDoc(pcbUuid);
  const pcbResult = await renameVerify(
    'pcb',
    async () => (await eda.dmt_Pcb.getPcbInfo(pcbUuid)).name,
    () => eda.dmt_Pcb.modifyPcbName(pcbUuid, NAME + '-PCB'),
    NAME + '-PCB'
  );
  steps.renamePcb = pcbResult;
  if (!pcbResult.ok) throw new Error('PCB 改名未落地');

  // ── 5. 板改名（放最后：前面的兜底可能换过板）──────────────────────
  phase = 'renameBoard';
  const boards1 = (await eda.dmt_Board.getAllBoardsInfo()) || [];
  const oldBoardName = boards1[0] && boards1[0].name;
  if (!oldBoardName) throw new Error('找不到当前板');
  const readBoardName = async () => {
    const b = await eda.dmt_Board.getBoardInfo(NAME);
    return b ? b.name : null;
  };
  const boardResult = await renameVerify(
    'board', readBoardName, () => eda.dmt_Board.modifyBoardName(oldBoardName, NAME), NAME
  );
  steps.renameBoard = boardResult;
  if (!boardResult.ok) throw new Error('板改名未落地');

  // ── 6. 回读 + 图纸校验 ──────────────────────────────────────────
  phase = 'verify';
  await waitTree();
  const finalBoards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
  if (finalBoards.length !== 1) throw new Error('最终板数应为 1，实际 ' + finalBoards.length);
  const fb = finalBoards[0];
  const finalSchUuid = fb.schematic && fb.schematic.uuid;
  const finalPageUuid = await pageOf(finalSchUuid);
  const sheet = await readSheet(finalPageUuid);

  if (sheet.symbol !== 'Sheet-Symbol_A4') throw new Error('图纸元件不是 Sheet-Symbol_A4，实际: ' + sheet.symbol);
  if (sheet.pageSize !== 'A4') throw new Error('图纸尺寸不是 A4，实际: ' + sheet.pageSize);
  if (String(sheet.border) !== '1') throw new Error('边框未启用，实际: ' + sheet.border);
  if (sheet.showTitleBlock !== true) throw new Error('明细表未显示');

  return {
    ok: true,
    projectUuid,
    editorVersion,
    boardCount: finalBoards.length,
    boardName: fb.name,
    schName: fb.schematic && fb.schematic.name,
    pcbName: fb.pcb && fb.pcb.name,
    fallbackUsed,
    sheet,
    steps,
  };
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
