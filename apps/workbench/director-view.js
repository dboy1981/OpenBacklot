import { msg } from './i18n.js';
import { h } from './dom.js';

export const DIRECTOR_MODES = {
  vertical_short_drama: msg('竖屏短剧'),
  landscape_cinema: msg('横屏电影'),
  landscape_drama: msg('横屏连续剧'),
  animation_film: msg('动画电影'),
  square_social: msg('方形社媒')
};

export const DIRECTOR_STANCES = {
  protagonist: { label: msg('正派核心'), tone: 'info' },
  antagonist: { label: msg('反派施压者'), tone: 'bad' },
  anti_hero: { label: msg('灰色反英雄'), tone: 'warn' },
  ally: { label: msg('同盟'), tone: 'ok' },
  foil: { label: msg('对照组'), tone: '' },
  catalyst: { label: msg('关键触发者'), tone: 'warn' }
};

function ratioClass(ratio) {
  if (ratio === '21:9') return 'ratio-21-9';
  if (ratio === '16:9') return 'ratio-16-9';
  if (ratio === '9:16') return 'ratio-9-16';
  if (ratio === '1:1') return 'ratio-1-1';
  return 'ratio-16-9';
}

function lightToneClass(text) {
  const s = String(text || '');
  const warm = /暖金|琥珀|暖黄|斜阳|夕阳|台灯|火光|余晖/.test(s);
  const cool = /冷青|冷光|月光|阴影|冷灰|阴暗|逆光|云影/.test(s);
  if (warm && cool) return 'tone-split';
  if (warm) return 'tone-warm';
  if (cool) return 'tone-cool';
  return 'tone-neutral';
}

export function renderDirectorDashboard(rev, { rawText = null } = {}) {
  let v = rev?.value;
  if (!v && typeof rev?.text === 'string') {
    try { v = JSON.parse(rev.text); } catch {}
  }
  if (!v && typeof rawText === 'string') {
    try { v = JSON.parse(rawText); } catch {}
  }
  v = v ?? {};
  const fmt = v.format ?? {};
  const cine = v.cinematography ?? {};
  const lc = v.lighting_and_color ?? {};
  const sound = v.sound_and_pacing ?? {};
  const tp = v.tension_profile ?? {};
  const mp = v.model_plan ?? {};
  const chars = Array.isArray(v.character_direction) ? v.character_direction : [];

  if (!fmt.aspect_ratio && !cine.framing_philosophy && !chars.length) {
    return h('pre', { class: 'diff', text: rawText || JSON.stringify(v, null, 2) });
  }

  const viewfinder = h('div', { class: 'dir-vf-box' },
    h('div', { class: `dir-frame ${ratioClass(fmt.aspect_ratio)}`, 'aria-hidden': 'true' },
      h('span', { class: 'dir-thirds-h top' }),
      h('span', { class: 'dir-thirds-h bot' }),
      h('span', { class: 'dir-thirds-v left' }),
      h('span', { class: 'dir-thirds-v right' }),
      h('span', { class: 'dir-vf-tag', text: fmt.aspect_ratio || '16:9' })),
    h('div', { class: 'dir-vf-meta' },
      h('span', { class: 'badge info', text: DIRECTOR_MODES[fmt.mode] ?? fmt.mode ?? msg('导演制式') }),
      fmt.avg_shot_duration ? h('span', { class: 'badge', text: msg`镜长 ${fmt.avg_shot_duration}` }) : null,
      fmt.target_runtime ? h('span', { class: 'badge', text: msg`片长 ${fmt.target_runtime}` }) : null,
      tp.archetype ? h('span', { class: 'badge warn', text: msg`张力原型 ${tp.archetype}` }) : null,
      tp.murch_priority ? h('span', { class: 'badge ok', text: `Murch ${tp.murch_priority}` }) : null));

  const hero = h('section', { class: 'card dir-hero' },
    viewfinder,
    h('div', { class: 'stack dir-hero-body' },
      v.analysis_rationale ? h('blockquote', { class: 'dir-rationale', text: v.analysis_rationale }) : null,
      fmt.cutting_rhythm ? h('p', { class: 'small' }, h('b', { text: msg('剪辑节奏：') }), fmt.cutting_rhythm) : null,
      Array.isArray(cine.forbidden_moves) && cine.forbidden_moves.length
        ? h('div', { class: 'row' },
          h('span', { class: 'small muted', text: msg('禁止运镜：') }),
          cine.forbidden_moves.map(m => h('span', { class: 'badge bad', text: m })))
        : null));

  const cineCard = h('section', { class: 'card flat stack' },
    h('h3', { text: msg('摄影与空间调度铁律') }),
    h('div', { class: 'dir-kv-grid' }, [
      [msg('构图原则'), cine.framing_philosophy],
      [msg('焦段策略'), cine.lens_strategy],
      [msg('运镜纪律'), cine.camera_discipline],
      [msg('轴线站位'), cine.axis_and_blocking]
    ].filter(([, val]) => val).map(([label, val]) =>
      h('div', { class: 'dir-kv-item' }, h('div', { class: 'dir-kv-label', text: label }), h('div', { class: 'dir-kv-val', text: val })))));

  const lightArc = Array.isArray(lc.light_arc) && lc.light_arc.length
    ? h('div', { class: 'dir-arc-list' }, lc.light_arc.map((step, i) =>
      h('div', { class: `dir-arc-step ${lightToneClass(step.key_light)}` },
        h('div', { class: 'row between' },
          h('span', { class: 'dir-arc-stage', text: `${i + 1}. ${step.stage}` }),
          h('div', { class: 'row' },
            step.key_to_fill ? h('span', { class: 'badge info', text: msg`光比 ${step.key_to_fill}` }) : null,
            step.color_grade_override && step.color_grade_override !== 'none' ? h('span', { class: 'badge ok', text: step.color_grade_override }) : null,
            step.mood ? h('span', { class: 'badge', text: step.mood }) : null)),
        h('p', { class: 'small', text: step.key_light }),
        Array.isArray(step.palette_hex) && step.palette_hex.length
          ? h('div', { class: 'dir-palette-strip', title: msg('Pixar Color Script 代表色带') },
            step.palette_hex.slice(0, 4).map(hex => {
              const sw = h('span', { class: 'dir-swatch', title: hex });
              const safe = String(hex).trim();
              if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(safe)) sw.style.backgroundColor = safe;
              return sw;
            }))
          : null)))
    : null;

  const lightCard = h('section', { class: 'card flat stack' },
    h('h3', { text: msg('光影、色彩与情绪弧线') }),
    h('div', { class: 'dir-kv-grid' }, [
      [msg('主光策略'), lc.lighting_style],
      [msg('核心色调'), lc.color_palette],
      [msg('影调质感'), lc.contrast_and_grain]
    ].filter(([, val]) => val).map(([label, val]) =>
      h('div', { class: 'dir-kv-item' }, h('div', { class: 'dir-kv-label', text: label }), h('div', { class: 'dir-kv-val', text: val })))),
    lightArc);

  const castSection = chars.length ? h('section', { class: 'stack' },
    h('div', { class: 'row between' },
      h('h3', { text: msg`人物定位与表演指导（${chars.length} 位）` }),
      h('span', { class: 'small muted', text: msg('心理状态自动转为下游分镜可见动作，禁止抽象心理直写进提示词') })),
    h('div', { class: 'dir-cast-grid' }, chars.map(c => {
      const st = DIRECTOR_STANCES[c.stance] ?? { label: c.stance || msg('未定位'), tone: '' };
      const initial = String(c.name || '?').trim().slice(0, 1);
      const bias = c.visual_bias ?? {};
      return h('article', { class: `card flat stack dir-char-card stance-${c.stance || 'default'}` },
        h('div', { class: 'row between' },
          h('div', { class: 'row' },
            h('span', { class: `dir-avatar ${st.tone}`, text: initial }),
            h('div', {},
              h('b', { text: c.name }),
              c.role_arc ? h('div', { class: 'small muted', text: c.role_arc }) : null)),
          h('span', { class: `badge ${st.tone}`, text: st.label })),
        c.inner_driver ? h('div', { class: 'dir-driver' },
          h('span', { class: 'dir-driver-tag', text: msg('潜台词/内核') }),
          h('span', { class: 'small', text: c.inner_driver })) : null,
        (bias.framing_and_angle || bias.lighting_ratio || bias.blocking_habit) ? h('div', { class: 'dir-bias-list' }, [
          [msg('机位偏置'), bias.framing_and_angle],
          [msg('光比偏置'), bias.lighting_ratio],
          [msg('站位习惯'), bias.blocking_habit]
        ].filter(([, val]) => val).map(([label, val]) =>
          h('div', { class: 'dir-bias-row' }, h('span', { class: 'dir-bias-k', text: label }), h('span', { class: 'small', text: val })))) : null,
        Array.isArray(c.psych_action_map) && c.psych_action_map.length ? h('div', { class: 'stack dir-psych-box' },
          h('div', { class: 'dir-subhead', text: msg('心理 → 可见动作转译') }),
          c.psych_action_map.map(p => h('div', { class: 'dir-psych-item' },
            h('span', { class: 'badge warn', text: p.state }),
            h('span', { class: 'small', text: p.visible_cues })))) : null,
        Array.isArray(c.signature_business) && c.signature_business.length ? h('div', { class: 'dir-tags-row' },
          h('span', { class: 'dir-subhead', text: msg('标志动作：') }),
          c.signature_business.map(b => h('span', { class: 'badge ok', text: b }))) : null,
        Array.isArray(c.forbidden_acting) && c.forbidden_acting.length ? h('div', { class: 'dir-tags-row' },
          h('span', { class: 'dir-subhead', text: msg('表演禁项：') }),
          c.forbidden_acting.map(f => h('span', { class: 'badge bad', text: f }))) : null);
    }))) : null;

  const tailPairs = [
    [msg('对白留白'), sound.dialogue_style],
    [msg('环境与配乐'), sound.bgm_and_sfx],
    [msg('出图模型'), mp.recommended_image_model],
    [msg('视频模型'), mp.recommended_video_model],
    [msg('兼容说明'), mp.compatibility_notes]
  ].filter(([, val]) => val);

  const footerCard = tailPairs.length ? h('section', { class: 'card flat stack' },
    h('h3', { text: msg('声音节奏与模型兼容策划') }),
    h('div', { class: 'dir-kv-grid' }, tailPairs.map(([label, val]) =>
      h('div', { class: 'dir-kv-item' }, h('div', { class: 'dir-kv-label', text: label }), h('div', { class: 'dir-kv-val', text: val }))))) : null;

  const rawJson = rawText || JSON.stringify(v, null, 2);
  const rawDetails = h('details', { class: 'card flat' },
    h('summary', { class: 'clickable small muted', text: msg('查看原始 JSON 结构') }),
    h('pre', { class: 'diff', text: rawJson }));

  return h('div', { class: 'stack dir-dash' },
    hero,
    h('div', { class: 'dir-pillars' }, cineCard, lightCard),
    castSection,
    footerCard,
    rawDetails);
}

// ── 四轨视听张力诊断仪表盘（零依赖原生 SVG：戏剧张力 × Block 视觉强度 × Cinemetrics ASL × 战略静默） ──
function quickTension(shot, idx, total) {
  const exp = Number(shot?.tension);
  if (Number.isFinite(exp) && exp >= 1 && exp <= 10) return exp;
  const roleMap = { hook: 7.5, setup: 3.5, escalation: 6.2, reaction: 6.0, turning_point: 8.6, climax: 9.5, aftermath: 3.2, cliffhanger: 8.8 };
  let s = roleMap[shot?.dramatic_role] ?? 4.8;
  const f = String(shot?.framing || '');
  if (/大特写|特写/.test(f)) s += 1.4;
  else if (/近景/.test(f)) s += 0.7;
  else if (/全景|远景/.test(f)) s -= 0.8;
  const dur = Number(shot?.duration) || 4;
  if (dur <= 2.5) s += 0.8;
  else if (dur >= 7) s -= 0.7;
  if (shot?.dramatic_silence) s += 0.8;
  const pos = total > 1 ? idx / (total - 1) : 0.5;
  if (!shot?.dramatic_role && pos >= 0.65 && pos <= 0.9) s += 0.5;
  return Math.max(1, Math.min(10, Math.round(s * 10) / 10));
}

function quickVisualIntensity(shot) {
  const f = String(shot?.framing || '');
  const scale = /大特写/.test(f) ? 9.5 : /特写/.test(f) ? 8.5 : /近景/.test(f) ? 7.2 : /全景|远景/.test(f) ? 2.5 : 5.0;
  const light = /16:1|剪影|8:1|半脸阴影|硬光|逆光|高对比/.test(String(shot?.light || '')) ? 8.5 : /侧光|阴影|斜阳|台灯/.test(String(shot?.light || '')) ? 6.2 : 3.4;
  const cam = /甩镜|急推|环绕|手持|跟拍/.test(String(shot?.camera || '')) ? 7.8 : /推|拉|摇|移/.test(String(shot?.camera || '')) ? 5.2 : 2.4;
  const dur = Math.max(1, Number(shot?.duration) || 4);
  const rhythm = Math.max(1.5, Math.min(9.5, 11.2 - dur * 1.1));
  return Math.round((scale * 0.32 + light * 0.28 + cam * 0.22 + rhythm * 0.18) * 10) / 10;
}

