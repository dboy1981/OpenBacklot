// Service results are shared with agents, saved projects and older clients.
// Format only known display fields. Keep identifiers, model names and user text intact.
import { msg, locale } from './i18n.js';

export function libraryCategories(categories = {}) {
  return Object.fromEntries(Object.entries(categories).map(([id, label]) => [id, msg(label)]));
}

export function connectionStatus(host) {
  return host.advice ? msg(host.advice) : msg('待验证');
}

// Routes on historical takes can contain only the original chain. Translate
// the service's own delimiters and tags, leaving provider/model values opaque.
export function routeChain(info) {
  const chain = info?.chain;
  if (!chain || locale === 'zh-CN') return chain;
  const route = info.route ?? info;
  if (route.host && !route.method && chain === route.host) return chain;
  if (chain === '当前 Agent → 本机读片核验（host-evidence）→ 不外发') return msg(chain);
  const auto = chain.match(/^宿主 Agent 平台隔离感知（agent-auto · (.+)）$/);
  if (auto) return msg`宿主 Agent 平台隔离感知（agent-auto · ${msg(auto[1])}）`;
  if (chain.startsWith('宿主 Agent 平台隔离感知 → ')) {
    return msg('宿主 Agent 平台隔离感知') + chain.slice('宿主 Agent 平台隔离感知'.length);
  }
  const local = chain.match(/^本机 → (Kokoro 本机神经语音|macOS 系统语音|Windows 系统语音|edge-tts 本地语音)(?:（(.+)）)? → (不外发|微软语音合成)$/);
  if (local) {
    const name = local[2] ? msg`${msg(local[1])}（${local[2]}）` : msg(local[1]);
    return [msg('本机'), name, msg(local[3])].join(' → ');
  }
  const mcp = chain.match(/^当前 Agent → MCP ([\w.-]+)(?:（(.+)）)? → 云端生成$/);
  if (mcp) {
    const tags = mcp[2]?.split(' · ') ?? [];
    if (['原生配音', '无声画面'].includes(tags.at(-1)) &&
        (route.nativeAudio != null || (!route.method && !route.modelHint))) {
      tags[tags.length - 1] = msg(tags.at(-1));
    }
    const server = tags.length ? msg`MCP ${mcp[1]}（${tags.join(' · ')}）` : 'MCP ' + mcp[1];
    return [msg('当前 Agent'), server, msg('云端生成')].join(' → ');
  }
  const destination = chain.match(/^(.+) → (本机执行|云端生成|执行位置未知)$/);
  if (destination) {
    const source = destination[1].replace(/^HTTP 端点（([\w-]+)）/, (_, preset) => msg`HTTP 端点（${preset}）`);
    return source + ' → ' + msg(destination[2]);
  }
  return ['任一在线宿主', '人工导入音轨', '人工复核'].includes(chain) ? msg(chain) : chain;
}

export function routeProblem(info) {
  if (!info || locale === 'zh-CN') return info?.reason;
  const route = info.route ?? info;
  switch (info.code) {
    case 'ROUTE_MISSING': return msg('未配置');
    case 'PRIVACY_BLOCKED':
      if (info.localOnly) return msg('当前设置不允许外发此内容。');
      return msg`请先授权将本作品的材料发送给 ${routeChain(info) || info.provider || route?.host || route?.server || msg('所选工具')}`;
    case 'ROUTE_OTHER_HOST': return route.host ? msg`此步骤需由 ${route.host} 执行。` : info.reason;
    case 'ROUTE_UNVERIFIED': return route.host ? msg`${route.host} 尚未上报模型目录。` : info.reason;
    case 'ROUTE_UNAVAILABLE':
      if (route?.engine) return msg(info.reason);
      if (route?.host && info.reason?.includes('最近上报')) return msg`${route.host} 的最新模型目录中没有 ${route.modelId}。`;
      if (route?.host) return msg`宿主 ${route.host} 未登记或已撤销。`;
      break;
  }
  return info.reason;
}

export function routeGuidance(info) {
  if (locale === 'zh-CN') return info.nextStep;
  if (info.localOnly && info.code === 'PRIVACY_BLOCKED') return msg('请导入已有素材，或明确同意关闭仅本机模式后再选择外部工具。');
  if (info.code === 'ROUTE_UNAVAILABLE') return msg('请在此选择工具或模型。');
  if (info.code === 'ROUTE_UNVERIFIED') return msg('请重新连接宿主并同步模型目录。');
  if (['PRIVACY_BLOCKED', 'ROUTE_OTHER_HOST'].includes(info.code)) return '';
  return info.nextStep;
}
