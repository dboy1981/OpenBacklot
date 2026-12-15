// Page commands: a host asks the open workbench to show something; the page confirms what it now shows.
import { randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';

const UI_ACTIONS = { show_review: '打开审核', show_compare: '两版对照', focus: '定位' };

export function createUiBridge({ handle, need, hostName, now }) {
  const pages = new Map();    // pageId -> { projectId, send(command), seen }
  const waiting = new Map();  // commandId -> { resolve }

  function uiBind(projectId, pageId, send) {
    pages.set(pageId, { projectId, send, seen: now() });
    return () => { if (pages.get(pageId)?.send === send) pages.delete(pageId); };
  }

  async function uiCommand(input, caller) {
    const project = handle(input.projectId);
    need(Object.hasOwn(UI_ACTIONS, input.action), 'action 须为 ' + Object.keys(UI_ACTIONS).join(' / '));
    const args = {
      episode: input.episode ?? null, shot: input.shot ?? null, use: input.use ?? null, tab: input.tab ?? null,
      mediaId: input.mediaId ?? null, a: input.a ?? null, b: input.b ?? null, at: input.at ?? null, asset: input.asset ?? null
    };
    if (input.action === 'show_compare') need(args.a && args.b, 'show_compare 须给 a、b 两个素材版本 ID');
    if (args.at != null) need(Number.isFinite(Number(args.at)) && Number(args.at) >= 0, 'at 须为非负秒数');
    // Check the referenced versions exist in this project before bothering the page.
    for (const id of [args.mediaId, args.a, args.b].filter(Boolean)) project.media.getMedia(id);
    const open = [...pages].filter(([, p]) => p.projectId === project.manifest.projectId);
    if (!open.length) return { delivered: false, message: '工作台没有打开这部作品', nextStep: '调用 open_workbench 生成链接让用户打开，再重试' };
    const command = { id: randomUUID(), action: input.action, label: UI_ACTIONS[input.action], ...args, from: hostName(caller?.actor) ?? null };
    const ack = await new Promise(resolve => {
      const timer = setTimeout(() => { waiting.delete(command.id); resolve(null); }, input.timeoutMs ?? 5000);
      waiting.set(command.id, { resolve: value => { clearTimeout(timer); waiting.delete(command.id); resolve(value); } });
      for (const [, p] of open) p.send(command);
    });
    if (!ack) return { delivered: false, commandId: command.id, message: '页面在线但没有确认，可能正在后台', nextStep: '请用户切到工作台窗口后重试' };
    return { delivered: true, commandId: command.id, page: ack.pageId, ok: ack.ok !== false, showing: ack.showing ?? null, message: ack.message ?? null };
  }

  function uiAck(input, caller) {
    if (caller?.kind !== 'user') throw new ProjectError('FORBIDDEN', '只有工作台页面可以确认界面命令');
    const w = waiting.get(input.commandId);
    if (!w) return { ok: false, message: '命令已过期' };
    w.resolve({ pageId: input.pageId ?? null, ok: input.ok, showing: input.showing ?? null, message: input.message ?? null });
    return { ok: true };
  }

  return { uiBind, uiCommand, uiAck };
}
