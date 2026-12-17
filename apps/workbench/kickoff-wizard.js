import { routeChain, routeProblem } from './service-labels.js';
import { msg } from './i18n.js';
// Single-page project kickoff wizard: story/script intake, routing/grants, preset, and start.
const EP_HEADING_RE = /(?:^|\n)[ \t]*(?:#{1,3}[ \t]*)?(?:第[一二三四五六七八九十百零\d]+[集话回幕]|EP\s*\d+|Episode\s*\d+)[^\n]*/i;

function analyzeLocalScript(text = '') {
  const value = String(text || '').replace(/\r\n?/g, '\n');
  const trimmed = value.trim();
  if (!trimmed) return null;
  const headings = [...value.matchAll(new RegExp(EP_HEADING_RE.source, 'gim'))].map(m => m[0].trim()).filter(Boolean);
  const chars = new Set();
  for (const m of value.matchAll(/^[ \t]*([^\s：:，。,【\[#△*>-]{1,10})[ \t]*(?:[（(][^）)\n]{0,16}[）)])?[ \t]*[：:][ \t]*\S/gm)) {
    const name = m[1].trim();
    if (name && !/^(?:场景|时间|地点|人物|角色|备注|旁白|画外音|字幕|音效|音乐|镜头|分镜|第.+集|EP\d+)$/i.test(name)) chars.add(name);
  }
  const scenes = new Set();
  for (const m of value.matchAll(/^[ \t]*(?:[【\[]\s*场景\s*\d*\s*[】\]]|场景\s*\d+)\s*([^\r\n·•\-—（(\[]+)/gm)) {
    const loc = m[1].trim().replace(/[：:]\s*$/, '');
    if (loc) scenes.add(loc);
  }
  return { chars: [...chars].slice(0, 12), scenes: [...scenes].slice(0, 12), episodeCount: Math.max(1, headings.length), length: trimmed.length };
}

function providerKeyOfRoute(rt) {
  if (!rt) return null;
  if (rt.method === 'agent-mcp') return 'mcp:' + rt.server;
  if (rt.method === 'host-model') return `${rt.host}:${rt.providerId}`;
  return null;
}

const PRESETS = [
  { id: 'one_click_auto', label: msg('全自动导演'), desc: msg('0 中途确认，整片匿名盲看后直出成片（兜底镜头如实披露）。') },
  { id: 'managed_fast', label: msg('联合导演（推荐）'), desc: msg('仅开拍前 1 次定调确认角色与画风，之后全自动拍完并盲看交付。') },
  { id: 'precision_control', label: msg('专业制作'), desc: msg('每一步文字与镜头均由你手动采纳。') }
];

const DELIVERY_PROFILES = [
  { id: 'cn-microdrama-vertical', label: msg('国内竖屏短剧（9:16）'), aspectRatio: 'portrait' },
  { id: 'global-vertical-ott', label: msg('出海竖屏 OTT（9:16）'), aspectRatio: 'portrait' },
  { id: 'broadcast-ebu-r128', label: msg('横屏广电/电影（16:9）'), aspectRatio: 'landscape' },
  { id: 'cinema-21-9', label: msg('电影宽银幕（21:9）'), aspectRatio: 'cinema_21_9' },
  { id: 'preview-internal', label: msg('内部预览'), aspectRatio: 'portrait' }
];

export async function kickoffWizard(project, { h, api, fileBase64, toast, showError, go }) {
  const pid = project.projectId;
  const root = h('div', { class: 'kickoff-wizard' });
  const openTab = tab => go(`#/p/${encodeURIComponent(pid)}/${tab}`);
  let info = await api(`/projects/${encodeURIComponent(pid)}/kickoff`);

  const state = {
    preset: info.policies?.kickoff?.preset || info.recommendedPreset || 'managed_fast',
    localOnly: Boolean(info.policies?.kickoff?.localOnly || info.policies?.localAssetPolicy?.mode === 'strict_local_only'),
    ownAssets: info.policies?.assetPrepPolicy?.ownAssets || 'ai',
    deliveryProfile: info.policies?.planDefaults?.deliveryProfile || 'cn-microdrama-vertical',
    aspectRatio: info.policies?.planDefaults?.aspectRatio || 'portrait',
    concept: '',
    scriptText: '',
    scriptName: msg('剧本.txt'),
    grants: {},
    clearManualReview: true,
    busy: false
  };

  const syncGrants = () => {
    const eff = info.routing?.effective ?? {};
    for (const cap of ['image', 'video', 'voice']) {
      const rt = eff[cap]?.route;
      const key = providerKeyOfRoute(rt);
      if (key && eff[cap]?.needsGrant) {
        const existing = (info.routing?.grants ?? []).find(g => g.capability === cap && g.provider === key);
        state.grants[`${cap}::${key}`] = existing ? Boolean(existing.allowed) : !state.localOnly;
      }
    }
  };
  syncGrants();

  async function handleScriptFile(file) {
    if (!file) return;
    try {
      if (/\.docx$/i.test(file.name)) {
        const base64 = await fileBase64(file);
        const parsed = await api(`/projects/${encodeURIComponent(pid)}/kickoff/parse-script`, {
          method: 'POST', body: { name: file.name, base64 }
        });
        state.scriptText = parsed.text || '';
        state.scriptName = parsed.name || file.name;
      } else {
        state.scriptText = await file.text();
        state.scriptName = file.name;
      }
      toast(msg`已载入剧本：${state.scriptName}`);
      paint();
    } catch (err) { showError(err); }
  }

  async function submit({ textOnly = false } = {}) {
    if (state.busy) return;
    state.busy = true;
    paint();
    try {
      const grants = Object.entries(state.grants).map(([k, allowed]) => {
        const [capability, provider] = k.split('::');
        return { capability, provider, allowed: state.localOnly ? false : Boolean(allowed) };
      });
      const intake = {};
      if (state.scriptText.trim()) {
        intake.originals = [{ name: state.scriptName || msg('剧本.txt'), text: state.scriptText }];
      } else if (state.concept.trim()) {
        intake.guidedBrief = { concept: state.concept.trim(), aspectRatio: state.aspectRatio };
      }
      const res = await api(`/projects/${encodeURIComponent(pid)}/kickoff`, {
        method: 'POST',
        body: {
          preset: state.preset,
          localOnly: state.localOnly,
          deliveryProfile: state.deliveryProfile,
          policies: {
            assetPrepPolicy: { ownAssets: state.ownAssets },
            planDefaults: { deliveryProfile: state.deliveryProfile, aspectRatio: state.aspectRatio }
          },
          grants,
          grantEffectiveDefaults: !state.localOnly,
          clearManualReview: state.clearManualReview,
          ...(Object.keys(intake).length ? { intake } : {}),
          initialPlan: textOnly ? { create: true, template: 'prepare', start: true } : { create: true, template: 'auto', start: true }
        }
      });
      toast(res.message || msg('开局配置已保存'));
      openTab('plan');
    } catch (err) {
      showError(err);
    } finally {
      state.busy = false;
      paint();
    }
  }

  function paint() {
    const eff = info.routing?.effective ?? {};
    const stats = analyzeLocalScript(state.scriptText);
    const hasOriginals = (info.originals?.length ?? 0) > 0;

    const storyCard = h('section', { class: 'card stack kickoff-story' },
      h('h3', { text: msg('1. 故事与剧本') }),
      hasOriginals
        ? h('div', { class: 'muted small', text: msg`项目已有 ${info.originals.length} 份原稿：${info.originals.map(o => o.name).join('、')}` })
        : null,
      h('label', { class: 'field' },
        h('span', { text: msg('一句话创意或补充说明（无现成剧本时填写）') }),
        h('textarea', {
          rows: 3,
          value: state.concept,
          placeholder: msg('例如：雨夜末班电车，售票员拾到一张明天日期的车票……（可注明风格、时长与画幅）'),
          oninput: e => { state.concept = e.target.value; }
        })),
      h('div', { class: 'row' },
        h('label', { class: 'btn small' },
          h('span', { text: msg('上传剧本文件（.txt / .md / .docx）') }),
          h('input', { type: 'file', accept: '.txt,.md,.docx', class: 'sr-only-copy', onchange: e => handleScriptFile(e.target.files?.[0]) })),
        state.scriptText ? h('span', { class: 'badge ok', text: msg`${state.scriptName} · ${stats?.length ?? 0} 字 · 约 ${stats?.episodeCount ?? 1} 集` }) : null),
      h('textarea', {
        rows: 5, 'aria-label': msg('完整剧本原文'),
        value: state.scriptText,
        placeholder: msg('也可直接粘贴完整剧本原文…'),
        oninput: e => { state.scriptText = e.target.value; }
      }),
      stats && (stats.chars.length || stats.scenes.length)
        ? h('div', { class: 'muted small', text: msg`预检识别：角色 ${stats.chars.join('、') || msg('待解析')} ｜ 场景 ${stats.scenes.join('、') || msg('待解析')}` })
        : null
    );

    const routeCard = h('section', { class: 'card stack' },
      h('div', { class: 'row between' },
        h('h3', { text: msg('2. 模型路由、画幅与授权') }),
        h('button', { class: 'small', text: msg('前往模型设置'), onclick: () => openTab('settings?section=models') })),
      h('div', { class: 'row' },
        ...['image', 'video', 'voice', 'review'].map(cap => {
          const r = eff[cap];
          return h('span', { class: 'badge ' + (r?.ok ? 'ok' : 'warn'), text: msg`${msg(r?.label ?? cap)}：${routeChain(r) || routeProblem(r) || msg('未配置')}` });
        })),
      h('div', { class: 'row kickoff-options' },
        h('label', { class: 'field' },
          h('span', { text: msg('交付画幅 / 渠道规格') }),
          h('select', {
            onchange: e => {
              const p = DELIVERY_PROFILES.find(x => x.id === e.target.value);
              if (p) { state.deliveryProfile = p.id; state.aspectRatio = p.aspectRatio; paint(); }
            }
          }, DELIVERY_PROFILES.map(p => h('option', { value: p.id, selected: state.deliveryProfile === p.id, text: p.label })))),
        h('label', { class: 'field' },
          h('span', { text: msg('角色/场景图片来源') }),
          h('select', { onchange: e => { state.ownAssets = e.target.value; } },
            [['ai', msg('全部由 AI 生成')], ['mixed', msg('部分自备，其余 AI 生成')], ['own', msg('全部使用本地自备素材')]].map(([v, t]) =>
              h('option', { value: v, selected: state.ownAssets === v, text: t }))))),
      h('label', { class: 'row' },
        h('input', { type: 'checkbox', checked: state.localOnly, onchange: e => { state.localOnly = e.target.checked; syncGrants(); paint(); } }),
        h('span', { text: msg('仅使用本地素材（禁止向云端模型发送材料）') }))
    );

    const modeCard = h('section', { class: 'card stack' },
      h('h3', { text: msg('3. 协作节奏') }),
      h('div', { class: 'row' },
        ...PRESETS.map(p => h('button', {
          class: 'kickoff-preset', 'aria-pressed': String(state.preset === p.id),
          onclick: () => { state.preset = p.id; paint(); }
        }, h('b', { text: p.label })))),
      h('div', { class: 'muted small', text: PRESETS.find(p => p.id === state.preset)?.desc || '' })
    );

    const footer = h('div', { class: 'row kickoff-footer' },
      h('button', { class: 'primary', disabled: state.busy, text: state.busy ? msg('保存中…') : msg('确认配置并开始制作'), onclick: () => submit({ textOnly: false }) }),
      h('button', { disabled: state.busy, text: msg('仅先准备文字与分镜'), onclick: () => submit({ textOnly: true }) }),
      h('button', { class: 'small', text: msg('进入批量上传'), onclick: () => openTab('import') })
    );

    root.replaceChildren(
      h('h1', { text: msg('开局引导') }),
      storyCard,
      routeCard,
      modeCard,
      footer
    );
  }

  paint();
  return root;
}
