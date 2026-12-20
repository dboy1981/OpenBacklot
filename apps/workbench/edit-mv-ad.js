import { msg } from './i18n.js';
// Specialized Studios panel: Music MV Studio & Performance / UA Ad Creative Studio.
// Zero external dependencies, strict CSP (no inline style attributes).
import { h, confirmDialog, toast } from './dom.js';
import { stageAspectRatio } from './stage-layer-model.js';

const frameRatio = value => value === 1 ? '1:1' : value > 1 ? '16:9' : '9:16';
const currentRatio = state => frameRatio(stageAspectRatio(state.plan, state.assets));
const ratioLabel = ratio => ratio === '16:9' ? msg('横屏 16:9') : ratio === '9:16' ? msg('竖屏 9:16') : msg('方形 1:1');
export const mvVideoRatio = o => o.width && o.height ? frameRatio(o.width / o.height) : o.variant?.mv?.ratio;
export const mvVideoLabel = o => mvVideoRatio(o) ? ratioLabel(mvVideoRatio(o)) : '';
const ratioNote = (from, to) => msg`${ratioLabel(from)} → ${ratioLabel(to)}，画面可能被裁切或留边。`;
export function confirmMvRatio(state, ratio) {
  const from = currentRatio(state);
  return !ratio || ratio === from || confirmDialog(msg('更改时间线画幅？'), ratioNote(from, ratio), msg('应用此版'));
}

const MV_PRESET_OPTIONS = [
  ['kpop_performance', msg('高燃舞台 / 动感流行')],
  ['cyber_edm', msg('赛博电音卡点')],
  ['cinematic_ballad', msg('电影抒情叙事')],
  ['retro_film', msg('复古胶片乐队')]
];
const MV_DENSITY_OPTIONS = [
  ['chill', msg('舒缓长镜')],
  ['normal', msg('标准卡点')],
  ['hyper', msg('爆燃快切')]
];
const AD_TEMPLATE_OPTIONS = [
  ['game_ua', msg('游戏买量高燃版')],
  ['ecommerce_promo', msg('电商爆款带货版')],
  ['app_growth', msg('App 拉新增长版')],
  ['brand_hype', msg('品牌大片预告版')]
];
const AD_PLATFORM_OPTIONS = [
  ['douyin', msg('抖音 / 巨量引擎 (9:16)')],
  ['tiktok', msg('TikTok / Reels (9:16)')],
  ['wechat', msg('微信视频号 (9:16)')],
  ['youtube', msg('YouTube 横屏 (16:9)')],
  ['universal', msg('全平台通用')]
];
const DURATION_OPTIONS = [
  ['15', msg('15 秒黄金档')],
  ['30', msg('30 秒主力档')],
  ['45', msg('45 秒深度档')]
];
const VARIANT_OPTIONS = [
  ['1', msg('1 个版本')],
  ['2', msg('2 个对比版')],
  ['3', msg('3 个测试版 (A/B/C)')],
  ['4', msg('4 个测试版 (A/B/C/D)')]
];

export function mvAdStudioPanel({ state, send, perform, button, choose, wrap, running, ui, onState, onOpenLyrics }) {
  const { assets = [], plan = {} } = state;
  const audios = assets.filter(a => a.kind === 'audio' && a.id !== plan.narration?.assetId);
  const voiceEnd = plan.narration?.enabled && plan.narration.volume > 0 ? plan.narration.cues.at(-1)?.end : null;
  const visuals = assets.filter(a => a.kind === 'video' || a.kind === 'image');
  const logos = assets.filter(a => a.kind === 'image');

  ui.mode ??= 'mv';
  ui.mvPreset ??= 'kpop_performance';
  ui.mvDensity ??= 'normal';
  ui.mvDuration ??= '30';
  ui.mvVariants ??= '3';
  ui.mvLyrics ??= true;
  ui.mvRatio ??= 'auto';
  const sourceRatio = currentRatio(state);
  const outputRatio = () => ui.mvRatio === 'auto' ? sourceRatio : ui.mvRatio;
  ui.mvNarrationMode ??= 'auto';
  if (ui.mvReportRevision !== state.revision) ui.mvReport = null;
  const mvPayload = () => ({
    preset: ui.mvPreset, cutDensity: ui.mvDensity, ratio: outputRatio(),
    targetDuration: Number(ui.mvDuration) || 30, variants: Number(ui.mvVariants) || 3,
    includeLyrics: ui.mvLyrics, narrationMode: ui.mvNarrationMode
  });
  const requestMvReport = action => perform(async () => {
    const res = await send('mv', { action, ...(action === 'plan' && mvPayload()) });
    ui.mvReport = res.mv;
    ui.mvReportRevision = state.revision;
    ui.revealMvReport = true;
  });

  ui.adTemplate ??= 'game_ua';
  ui.adPlatform ??= 'douyin';
  ui.adDuration ??= '15';
  ui.adVariants ??= '3';
  ui.adHook ??= '';
  ui.adPoints ??= '';
  ui.adCta ??= '';
  ui.adLogo ??= '';

  const root = h('div', { class: 'vs-special-studio' });
  const resultBox = h('div', { class: 'ed-review-result', 'aria-live': 'polite' });

  const renderSummary = () => {
    resultBox.replaceChildren();
    if (ui.mode === 'mv' && ui.mvReport) {
      const r = ui.mvReport;
      if (r.action === 'analyze') {
        const secs = (r.song.sections || []).map(s => `${s.roleName} ${s.start}–${s.end}s`).join(' · ');
        resultBox.append(
          h('strong', { text: msg`歌曲结构：${r.song.bpm ?? '--'} BPM · ${r.song.sections?.length || 0} 段 · ${r.song.drops?.length || 0} 处爆点` }),
          h('p', { class: 'muted small', text: secs || msg('未识别出明显段落') })
        );
      } else if (r.variants?.length) {
        resultBox.append(
          h('strong', { text: msg`已生成 ${r.variants.length} 套 MV 方案（${r.bpm ?? '--'} BPM）` }),
          ...r.variants.map((v, idx) => h('div', { class: 'vs-version-card' },
            h('strong', { text: `${v.name} · ${v.slotCount} 镜 · ${v.duration}s` }),
            h('div', { class: 'small mv-frame', text: v.plan.ratio === sourceRatio
              ? ratioLabel(v.plan.ratio) : ratioNote(sourceRatio, v.plan.ratio) }),
            v.narrationOmitted && h('p', { class: 'small', text: msg('此版不混入原旁白') }),
            v.narrationConflict && h('p', { class: 'small warn', text: msg('此版时长不足以保留完整旁白') }),
            h('p', { class: 'muted small', text: v.notes.join('；') }),
            button(msg('应用此 MV 方案'), () => perform(async () => {
              if (!await confirmMvRatio(state, v.plan.ratio)) return;
              const next = await send('mv', { action: 'apply', ...mvPayload(), ratio: v.plan.ratio, variantIndex: idx });
              onState(next, { applied: true });
              toast(msg('已应用 MV 方案到时间线'));
            }), running || !!v.narrationConflict, 'small')
          ))
        );
      }
    } else if (ui.mode === 'ad' && ui.adReport) {
      const r = ui.adReport;
      const audit = r.audit;
      if (audit) {
        resultBox.append(
          h('strong', { text: msg`买量体检：总分 ${audit.overallScore}/100 · 前 3 秒钩子 ${audit.hookScore}/100` }),
          h('p', { class: 'muted small', text: audit.safeZoneNote }),
          ...audit.checks.map(ck => h('p', { class: 'small', text: `[${ck.status.toUpperCase()}] ${ck.label}：${ck.detail}` }))
        );
      }
      if (r.variants?.length) {
        resultBox.append(
          ...r.variants.map((v, idx) => h('div', { class: 'vs-version-card' },
            h('strong', { text: `${v.name} · ${v.duration}s` }),
            h('p', { class: 'muted small', text: v.hypothesis }),
            button(msg('应用此买量版本'), () => perform(async () => {
              const next = await send('ad', {
                action: 'apply',
                ...buildAdPayload(),
                variantIndex: idx
              });
              onState(next);
              toast(msg('已应用买量方案到时间线'));
            }), running, 'small')
          ))
        );
      }
    }
  };

  const buildAdPayload = () => {
    const sellingPoints = String(ui.adPoints || '').split(/[\n,，、]+/).map(x => x.trim()).filter(Boolean);
    return {
      template: ui.adTemplate,
      platform: ui.adPlatform,
      targetDuration: Number(ui.adDuration) || 15,
      variants: Number(ui.adVariants) || 3,
      ...(ui.adHook.trim() && { hookText: ui.adHook.trim() }),
      ...(sellingPoints.length && { sellingPoints }),
      ...(ui.adCta.trim() && { ctaText: ui.adCta.trim() }),
      ...(ui.adLogo && { logoAssetId: ui.adLogo })
    };
  };

  const modeBar = h('div', { class: 'vs-pane-actions' },
    button(msg('🎵 音乐 MV 工坊'), () => { ui.mode = 'mv'; onState(state); }, false, ui.mode === 'mv' ? 'small primary' : 'small'),
    button(msg('🔥 买量广告工坊'), () => { ui.mode = 'ad'; onState(state); }, false, ui.mode === 'ad' ? 'small primary' : 'small')
  );

  root.append(modeBar);

  if (ui.mode === 'mv') {
    const noAudio = !audios.length;
    const noVisual = !visuals.length;
    const frameHint = h('div', { class: 'small mv-frame', 'aria-live': 'polite' });
    const updateFrame = () => {
      frameHint.textContent = sourceRatio === outputRatio() ? '' : ratioNote(sourceRatio, outputRatio());
    };
    updateFrame();
    root.append(
      h('p', { class: 'muted small', text: msg('按歌曲前奏/主歌/副歌/爆点结构自动分配镜头时长、曲线变速与冲击特效。') }),
      h('fieldset', { class: 'vs-insp-form', disabled: running, onchange: () => {
        ui.mvReport = null;
        resultBox.replaceChildren();
      } },
        wrap(msg('MV 视觉流派'), choose(MV_PRESET_OPTIONS, ui.mvPreset, v => { ui.mvPreset = v; })),
        wrap(msg('画幅比例'), choose([
          ['auto', msg`跟随时间线 · ${sourceRatio}`],
          ...['16:9', '9:16', '1:1'].map(ratio => [ratio, ratioLabel(ratio)])
        ], ui.mvRatio, v => { ui.mvRatio = v; updateFrame(); })),
        frameHint,
        wrap(msg('卡点切镜密度'), choose(MV_DENSITY_OPTIONS, ui.mvDensity, v => { ui.mvDensity = v; })),
        wrap(msg('目标片长 / 秒'), h('input', {
          type: 'number', min: 5, max: 180, step: 1, value: ui.mvDuration,
          onchange: e => { ui.mvDuration = String(e.target.valueAsNumber || 30); }
        })),
        wrap(msg('生成方案数'), choose(VARIANT_OPTIONS.slice(0, 3), ui.mvVariants, v => { ui.mvVariants = v; })),
        voiceEnd ? wrap(msg('原片旁白'), choose([
          ['auto', msg('过长时不混入')], ['keep', msg('保留完整旁白')], ['off', msg('不混入旁白')]
        ], ui.mvNarrationMode, v => { ui.mvNarrationMode = v; })) : null,
        voiceEnd ? h('div', { class: 'small muted', text: msg`旁白结束于 ${voiceEnd} 秒` }) : null,
        plan.subtitle ? h('label', { class: 'vs-check-row' },
          h('input', { type: 'checkbox', checked: ui.mvLyrics, onchange: e => { ui.mvLyrics = e.target.checked; } }),
          h('span', { text: msg('同步叠加动态歌词字幕') })
        ) : null
      ),
      h('div', { class: 'vs-pane-actions' },
        button(msg('分析歌曲结构'), () => requestMvReport('analyze'), running || noAudio, 'small'),
        button(msg('生成 MV 方案'), () => requestMvReport('plan'), running || noAudio || noVisual, 'small primary'),
        button(msg('一键批量渲染 MV'), () => perform(async () => {
          const note = voiceEnd && ui.mvNarrationMode === 'auto' ? msg('时长不足的版本不混入原旁白，原时间线不变。') : '';
          const frame = frameHint.textContent || ratioLabel(outputRatio());
          if (!await confirmDialog(msg('批量渲染多版 MV 候选？'), [frame, msg('将保留当前时间线，后台渲染各流派/密度候选到右侧「版本」栏。'), note].filter(Boolean).join(' '), msg('开始渲染'))) return;
          const next = await send('mv', { action: 'render', ...mvPayload() });
          onState(next);
        }), running || noAudio || noVisual, 'small'),
        onOpenLyrics ? button(msg('🎤 智能歌词卡点'), onOpenLyrics, false, 'small') : null
      ),
      h('p', { class: 'muted small', text: msg('生成方案后可查看每版时长。要看视频，请渲染后到右侧「版本」中播放。') })
    );
    if (noAudio) root.append(h('p', { class: 'small muted', text: msg('请先在「素材」页导入音乐文件（MP3/WAV/M4A）。') }));
  } else {
    const noVisual = !visuals.length;
    root.append(
      h('p', { class: 'muted small', text: msg('按「前 3 秒钩子 → 核心卖点 → 高潮爆发 → 行动转化 CTA」结构批量裂变投放测试素材。') }),
      h('fieldset', { class: 'vs-insp-form', disabled: running },
        wrap(msg('买量行业模板'), choose(AD_TEMPLATE_OPTIONS, ui.adTemplate, v => { ui.adTemplate = v; })),
        wrap(msg('投放目标渠道'), choose(AD_PLATFORM_OPTIONS, ui.adPlatform, v => { ui.adPlatform = v; })),
        wrap(msg('投放时长档位'), choose(DURATION_OPTIONS, ui.adDuration, v => { ui.adDuration = v; })),
        wrap(msg('裂变变体数量'), choose(VARIANT_OPTIONS, ui.adVariants, v => { ui.adVariants = v; })),
        wrap(msg('前 3 秒钩子文案'), h('input', {
          type: 'text', value: ui.adHook, placeholder: msg('例如：开局一击清屏！'),
          onchange: e => { ui.adHook = e.target.value; }
        })),
        wrap(msg('核心卖点（逗号或换行分隔）'), h('textarea', {
          rows: 2, value: ui.adPoints, placeholder: msg('例如：角色十连抽卡，技能全屏爆发，零氪福利'),
          onchange: e => { ui.adPoints = e.target.value; }
        })),
        wrap(msg('结尾转化 CTA'), h('input', {
          type: 'text', value: ui.adCta, placeholder: msg('例如：立即下载 · 登录领十连抽'),
          onchange: e => { ui.adCta = e.target.value; }
        })),
        logos.length ? wrap(msg('品牌角标 Logo（可选）'), choose(
          [['', msg('不加角标')], ...logos.map(l => [l.id, l.name])],
          ui.adLogo, v => { ui.adLogo = v; }
        )) : null
      ),
      h('div', { class: 'vs-pane-actions' },
        button(msg('投放合规体检'), () => perform(async () => {
          const res = await send('ad', { action: 'audit', template: ui.adTemplate, platform: ui.adPlatform });
          ui.adReport = res.ad;
          renderSummary();
        }), running || noVisual, 'small'),
        button(msg('生成裂变方案'), () => perform(async () => {
          const res = await send('ad', { action: 'plan', ...buildAdPayload() });
          ui.adReport = res.ad;
          renderSummary();
        }), running || noVisual, 'small primary'),
        button(msg('批量渲染 A/B 测试版'), () => perform(async () => {
          if (!await confirmDialog(msg('批量渲染买量测试变体？'), msg('将保留当前时间线，后台渲染多版 A/B 投放候选到右侧「版本」栏。'), msg('开始裂变渲染'))) return;
          const next = await send('ad', { action: 'render', ...buildAdPayload() });
          onState(next);
        }), running || noVisual, 'small')
      )
    );
  }

  renderSummary();
  root.append(resultBox);
  if (ui.mode === 'mv' && ui.revealMvReport) {
    ui.revealMvReport = false;
    requestAnimationFrame(() => {
      if (resultBox.isConnected) resultBox.scrollIntoView({ block: 'start' });
    });
  }
  return root;
}
