import { msg } from './i18n.js';
// Explicit opt-in only. Never feed returned text into a save or generation API.
export async function askDirector({ api, projectId, episode, area, seq, instruction, active = () => true }) {
  const path = '/projects/' + encodeURIComponent(projectId) + '/director-advice';
  const check = () => {
    if (!active()) throw new DOMException(msg('预览已关闭或已切换镜头。'), 'AbortError');
  };
  check();
  const start = Date.now();
  let reply = await api(path, { method: 'POST', body: { episode, area, seq, instruction } });
  check();
  while (reply.phase !== 'done') {
    if (Date.now() - start > 120000) throw Error(msg('等待超时，仍可用本地预览。'));
    await new Promise(resolve => setTimeout(resolve, 1400));
    check();
    reply = await api(path + '?key=' + encodeURIComponent(reply.key));
    check();
  }
  if (reply.error || !reply.result?.instruction) throw Error(reply.error || msg('未收到可用的建议。'));
  return reply.result;
}
