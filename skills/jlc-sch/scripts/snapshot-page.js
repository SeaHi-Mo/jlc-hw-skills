/**
 * jlc-sch / snapshot-page.js
 *
 * **图页快照 / 回滚**：脚本改图之前必须先留底，改坏了能一键还原。
 * （教训来源：一次 `plan-symbols --apply` 后靠坐标硬凑回退，修了三轮仍未复原。）
 *
 * 存什么：每个器件/符号的 `primitiveId + x + y + rotation`，每条导线的 `primitiveId + line`。
 * 不存图页本身——**只删/改图元，不动图页**。
 *
 * 用法：
 *   # 存快照
 *   --args '{"pageName":"主控","mode":"dump","file":"D:/tmp/snap-main.json"}'
 *   # 回滚
 *   --args '{"pageName":"主控","mode":"restore","file":"D:/tmp/snap-main.json"}'
 */

const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const PAGE_NAME = args.pageName ? String(args.pageName).trim() : '';
const MODE = String(args.mode || 'dump').toLowerCase();
const FILE = args.file ? String(args.file).trim() : '';

let phase = 'init';

function preflight() {
  if (typeof eda === 'undefined' || !eda.sys_Environment) throw new Error('不在编辑器环境里');
  if (!eda.sys_Environment.isClient()) throw new Error('当前不是桌面客户端');
  return String(eda.sys_Environment.getEditorCurrentVersion() || '');
}
const editorVersion = preflight();

try {
  if (!FILE) throw new Error('MISSING_ARG —— 需要 file（快照文件路径）');

  phase = 'locatePage';
  const sch = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
  const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()).filter((p) => p.parentSchematicUuid === sch.uuid);
  const page = PAGE_NAME ? pages.find((p) => String(p.name) === PAGE_NAME) : pages[0];
  if (!page) throw new Error('找不到图页「' + PAGE_NAME + '」');
  const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  try { if (eda.dmt_EditorControl.activateDocument) await eda.dmt_EditorControl.activateDocument(tabId); } catch (e) { /* 旧版本 */ }
  await eda.dmt_EditorControl.waitForDocumentReady(tabId);

  phase = 'collect';
  const comps = (await eda.sch_PrimitiveComponent.getAll()) || [];
  const wires = (await eda.sch_PrimitiveWire.getAll()) || [];

  if (MODE === 'dump') {
    const snap = {
      page: page.name,
      takenAt: new Date().toISOString(),
      editorVersion,
      components: comps.map((c) => ({
        id: String(c.primitiveId), type: c.componentType, net: c.net || c.name || null,
        designator: c.designator || null, x: c.x, y: c.y, rotation: c.rotation,
      })),
      wires: wires.map((w) => ({ id: String(w.primitiveId), line: w.line })),
    };
    const text = JSON.stringify(snap);
    // saveFileToFileSystem 需要 File|Blob；直接传字符串会报 readAsDataURL 失败
    const blob = new Blob([text], { type: 'application/json' });
    const okWrite = await eda.sys_FileSystem.saveFileToFileSystem(FILE, blob, undefined, true);
    return {
      ok: true, mode: 'dump', page: page.name, file: FILE, written: okWrite,
      counts: { components: snap.components.length, wires: snap.wires.length },
      note: '快照已写入；改图后用 mode:"restore" 回滚',
    };
  }

  if (MODE === 'restore') {
    phase = 'readSnapshot';
    const raw = await eda.sys_FileSystem.readFileFromFileSystem(FILE);
    const text = (typeof raw === 'string') ? raw : (raw && raw.text ? await raw.text() : String(raw));
    const snap = JSON.parse(text);
    if (!snap || !Array.isArray(snap.components)) throw new Error('快照格式不对：缺 components');

    phase = 'restoreComponents';
    const byId = new Map(comps.map((c) => [String(c.primitiveId), c]));
    let restored = 0, missing = [];
    for (const s of snap.components) {
      const live = byId.get(s.id);
      if (!live) { missing.push(s.id); continue; }
      const changed = live.x !== s.x || live.y !== s.y || live.rotation !== s.rotation;
      if (!changed) continue;
      const a = (await eda.sch_PrimitiveComponent.get([s.id]))[0].toAsync();
      a.setState_X(s.x); a.setState_Y(s.y); a.setState_Rotation(s.rotation);
      await a.done();
      restored++;
    }

    phase = 'restoreWires';
    const wById = new Map(wires.map((w) => [String(w.primitiveId), w]));
    let wiresRestored = 0;
    for (const s of snap.wires) {
      const live = wById.get(s.id);
      if (!live) continue;
      if (JSON.stringify(live.line) === JSON.stringify(s.line)) continue;
      const a = (await eda.sch_PrimitiveWire.get([s.id]))[0].toAsync();
      a.setState_Line(s.line);
      await a.done();
      wiresRestored++;
    }

    await eda.sch_Document.save();
    return {
      ok: true, mode: 'restore', page: page.name, file: FILE,
      restored: { components: restored, wires: wiresRestored },
      missing: missing.length ? missing : undefined,
      note: '已回滚并保存；建议复跑 audit-symbols + 网表核对',
    };
  }

  throw new Error('mode 只能是 dump / restore');
} catch (e) {
  throw new Error('[' + phase + '] ' + ((e && e.message) || e));
}
