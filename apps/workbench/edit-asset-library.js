import { msg } from './i18n.js';
// Open Asset Library 2.0 browser & author panel for Video Studio.
// Supports .cube 3D LUTs, dynamic stickers, blend overlays, and reusable fx_preset stacks.
// Zero frameworks, strict CSP (no inline style attributes).
import { h, opId, formDialog, confirmDialog, toast } from './dom.js';

const KIND_TABS = [
  ['', msg('全部资源包')],
  ['lut', msg('3D LUT 滤镜')],
  ['sticker', msg('贴纸 / 花字')],
  ['overlay_fx', msg('光效 / 叠层')],
  ['fx_preset', msg('特效组合包')]
];

const KIND_LABELS = Object.fromEntries(KIND_TABS.filter(([k]) => k));
const SCOPE_LABELS = { builtin: msg('内置'), global: msg('全局库'), project: msg('本作品') };

// Use the catalogue defaults as the field schema, including on layers saved before pack: references.
export async function builtinMotionDialog(pack, existing = null) {
  const params = { ...pack.params, ...existing?.spec?.params };
  const labels = {
    label: msg('标签'), title: msg('标题'), text: msg('正文'), name: msg('名称'), accentColor: msg('强调色'),
    textColor: msg('文字颜色'), unit: msg('单位'), sender: msg('发送人'), time: msg('时间'),
    from: typeof pack.params.from === 'number' ? msg('起始数值') : msg('方向'), to: msg('目标数值'),
    decimals: msg('小数位数'), items: msg('步骤（每行一项，最多 5 项）'), messages: msg('弹幕（每行一条，最多 6 条）'),
    direction: msg('方向'), edgeColor: msg('边缘颜色'), side: msg('位置'), strength: msg('强度'), density: msg('密度')
  };
  const keys = Object.keys(pack.params);
  const fields = keys.map(key => {
    const value = params[key], array = Array.isArray(pack.params[key]);
    const direction = ['left','right'].includes(pack.params[key]);
    return { name: key, label: labels[key] || key, value: array && Array.isArray(value) ? value.join('\n') : value,
      ...(array ? { type: 'textarea' } : direction ? { type: 'select', options: [['left', msg('左')], ['right', msg('右')]] }
        : key.endsWith('Color') ? { type: 'color' } : {}) };
  });
  const answer = await formDialog(pack.name, [
    { type: 'static', text: pack.description }, ...fields,
    ...(existing?.placement === 'clip' ? [] : [{ name: 'start', label: msg('叠层开始秒数（仅透明叠层生效）'), value: existing?.start ?? 0, required: true }]),
    { name: 'duration', label: msg('时长（秒）'), value: existing ? +(existing.end-existing.start).toFixed(3) : pack.defaults.duration, required: true }
  ], existing ? msg('重渲替换') : msg('应用到时间线'));
  if (!answer) return null;
  const values = {};
  for (const key of keys) {
    const raw = answer[key];
    values[key] = Array.isArray(pack.params[key]) ? raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      : typeof pack.params[key] === 'number' ? Number(raw) : raw;
  }
  return { params: values, ...(answer.start != null && { start: Number(answer.start) }), duration: Number(answer.duration) };
}

export function assetLibraryPanel({ state, activeClip, send, perform, button, choose, wrap, running, ui, onState }) {
  ui.kind ??= '';
  ui.packs ??= null;
  ui.loading ??= false;

  const box = h('div', { class: 'em-library' });
  const listEl = h('div', { class: 'vs-version-list' });

  const loadPacks = async () => {
    if (ui.loading) return;
    ui.loading = true;
    try {
      const res = await send('library', { action: 'list', ...(ui.kind ? { kind: ui.kind } : {}) });
      ui.packs = res.library?.packs || [];
    } catch {
      ui.packs = [];
    } finally {
      ui.loading = false;
      ui.paintList?.();
    }
  };

  const paintList = () => {
    listEl.replaceChildren();
    if (!ui.packs) {
      listEl.append(h('p', { class: 'muted small', text: msg('正在读取开放资源库…') }));
      return;
    }
    if (!ui.packs.length) {
      listEl.append(h('p', { class: 'muted small', text: msg('当前分类暂无资源包，可新建 .cube 滤镜、保存当前片段预设或让 Agent 现场设计入库。') }));
      return;
    }
    for (const pack of ui.packs) {
      const tagLine = [
        KIND_LABELS[pack.kind] || pack.kind,
        SCOPE_LABELS[pack.scope] || pack.scope,
        pack.format,
        ...(pack.tags || []).slice(0, 3)
      ].join(' · ');

      listEl.append(h('div', { class: 'vs-version-card' },
        h('strong', { text: pack.name }),
        h('small', { class: 'muted', text: tagLine }),
        pack.lottie?.warning ? h('small', { text: pack.lottie.warning }) : null,
        pack.description ? h('p', { class: 'muted small', text: pack.description }) : null,
        h('div', { class: 'vs-pane-actions' },
          button(msg('应用到时间线'), () => perform(async () => {
            const payload = { action: 'apply', id: pack.id, kind: pack.kind };
            if (pack.kind === 'fx_preset') payload.clip = (activeClip ?? 0) + 1;
            const next = await send('library', payload);
            onState(next);
            toast(msg('已应用资源包：') + pack.name);
          }), running || !state.plan.clips.length, 'small primary'),
          pack.scope === 'builtin' && pack.format === 'web_motion' ? button(msg('调整参数'), async () => {
            const config = await builtinMotionDialog(pack);
            if (config) await perform(async () => onState(await send('library', {
              action: 'apply', id: pack.id, kind: pack.kind, ...config
            })));
          }, running || !state.plan.clips.length, 'small') : null,
          pack.scope !== 'builtin' ? button(msg('删除'), () => perform(async () => {
            if (!await confirmDialog(msg('删除该资源包？'), pack.name, msg('确认删除'))) return;
            await send('library', { action: 'remove', id: pack.id, kind: pack.kind, scope: pack.scope });
            toast(msg('已删除资源包'));
            await loadPacks();
          }), running, 'small') : null
        )
      ));
    }
  };

  const controls = h('div', { class: 'vs-pane-actions' },
    button(msg('导入 Lottie 贴纸'), async () => {
      const ans = await formDialog(msg('导入 Lottie 贴纸'), [
        { name: 'file', label: msg('自包含矢量动画（.json，最大 3 MiB）'), type: 'file', accept: '.json,application/json', required: true }
      ], msg('导入'));
      if (!ans?.file) return;
      await perform(async () => {
        if (ans.file.size > 3 * 1024 * 1024) throw new Error(msg('自包含矢量动画（.json，最大 3 MiB）'));
        const lottieJson = JSON.parse(await ans.file.text());
        const result = await send('library', {
          action: 'create', kind: 'sticker', scope: 'global', id: 'lottie-' + opId(),
          name: ans.file.name, origin: 'user', license: 'user', lottieJson
        });
        toast(result.library.pack.lottie.warning || msg('已导入 Lottie 贴纸'));
        ui.kind = 'sticker';
        await loadPacks();
      });
    }, running, 'small'),
    button(msg('新建 .cube LUT'), async () => {
      const ans = await formDialog(msg('生成自定义 .cube 3D LUT'), [
        { name: 'name', label: msg('滤镜名称'), required: true, placeholder: msg('例如：霓虹暗夜青橙') },
        { name: 'contrast', label: msg('对比度 (0.5–1.8)'), value: '1.14' },
        { name: 'saturation', label: msg('饱和度 (0–2.0)'), value: '1.15' },
        { name: 'temperature', label: msg('色温 (-1 冷 到 1 暖)'), value: '0.08' },
        { name: 'fadeBlack', label: msg('胶片褪黑 (0–0.25)'), value: '0.02' },
        { name: 'tags', label: msg('标签（逗号分隔）'), placeholder: msg('mv, game_ad') }
      ], msg('生成并入库'));
      if (!ans) return;
      await perform(async () => {
        await send('library', {
          action: 'create',
          kind: 'lut',
          name: ans.name.trim(),
          tags: String(ans.tags || '').split(/[,，、\s]+/).filter(Boolean),
          origin: 'user',
          lutRecipe: {
            contrast: Number(ans.contrast) || 1.1,
            saturation: Number(ans.saturation) || 1.1,
            temperature: Number(ans.temperature) || 0,
            fadeBlack: Number(ans.fadeBlack) || 0
          }
        });
        toast(msg('已生成标准 .cube 滤镜并保存到全局资源库'));
        await loadPacks();
      });
    }, running, 'small'),
    button(msg('当前片段存为预设'), async () => {
      const ans = await formDialog(msg('将当前片段风格存为预设包'), [
        { name: 'name', label: msg('预设名称'), required: true, placeholder: msg('例如：我的买量高燃爆点') },
        { name: 'tags', label: msg('适用标签'), placeholder: msg('game_ad, mv') }
      ], msg('保存预设'));
      if (!ans) return;
      await perform(async () => {
        await send('library', {
          action: 'save_from_clip',
          clip: (activeClip ?? 0) + 1,
          name: ans.name.trim(),
          tags: String(ans.tags || '').split(/[,，、\s]+/).filter(Boolean)
        });
        toast(msg('已保存特效风格组合包到全局资源库'));
        await loadPacks();
      });
    }, running || !state.plan.clips.length, 'small'),
    button(msg('刷新库'), () => loadPacks(), running, 'small')
  );

  if (!state.plan.clips.length) box.append(h('span', { class: 'muted small', text: msg('先把素材加入时间线，再应用资源。') }));
  box.append(
    wrap(msg('资源分类'), choose(KIND_TABS, ui.kind, v => { ui.kind = v; loadPacks(); })),
    controls,
    listEl
  );

  ui.paintList = paintList;
  paintList();
  if (!ui.packs && !ui.loading) loadPacks();

  return box;
}
