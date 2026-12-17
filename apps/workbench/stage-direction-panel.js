import { msg } from './i18n.js';
import { h } from './dom.js';
import { askDirector } from './director-advisor.js';
import { planStageDirection } from '/stage-direction.js';
import { resolveOutputSize, stageKeyTime } from '/stage-math.js';

function showPreview({ plan, source, render, init, apply, active, note }) {
  const scene = plan.stage;
  const duration = Number(scene.duration);
  const canvas = h('canvas', { ...resolveOutputSize(scene.aspectRatio, 720), 'aria-label': msg('走位预演') });
  const pipeline = init(canvas);
  const modal = h('dialog', { class: 'direction-preview', 'aria-label': msg('走位与运镜预演') });
  const slider = h('input', { type: 'range', min: 0, max: duration, step: 'any', value: 0, 'aria-label': msg('预演进度') });
  const clock = h('output');
  let time = 0, frame = 0, view = 'camera';
  const play = h('button', { type: 'button', text: msg('播放'), disabled: !pipeline, onclick: () => frame ? pause() : start() });
  const toggle = h('button', { type: 'button', text: msg('俯视'), disabled: !pipeline, onclick: () => {
    view = view === 'camera' ? 'top' : 'camera';
    toggle.textContent = view === 'camera' ? msg('俯视') : msg('机位');
    draw(time);
  } });
  function draw(at) {
    time = stageKeyTime(at, duration);
    slider.value = time;
    clock.textContent = time.toFixed(2) + ' / ' + duration.toFixed(2) + ' s';
    if (pipeline) render({ canvas, pipeline, stageScene: scene, viewMode: view, playhead: time });
  }
  function pause() {
    cancelAnimationFrame(frame);
    frame = 0;
    play.textContent = time >= duration ? msg('重播') : msg('播放');
  }
  function start() {
    const zero = performance.now() - (time >= duration ? 0 : time * 1000);
    play.textContent = msg('暂停');
    function tick(now) {
      if (!modal.open) return;
      const at = Math.min((now - zero) / 1000, duration);
      if (time !== stageKeyTime(at, duration)) draw(at);
      if (at >= duration) pause();
      else frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
  }
  slider.oninput = () => { pause(); draw(+slider.value); };
  const body = h('div', { class: 'direction-layout' },
    h('div', { class: 'direction-screen' }, pipeline ? canvas : h('p', { text: msg('当前设备无法显示 WebGL 画面，可逐项核对下方时间和动作。') })),
    h('div', { class: 'direction-detail stack' },
      h('b', { text: msg('走位与运镜预演') }),
      h('p', { class: 'small', text: source || msg('根据本镜分镜建议') }),
      note ? h('p', { class: 'small', text: note }) : null,
      h('div', { class: 'direction-beats' }, plan.events.map(event => h('button', {
        type: 'button', text: event.time.toFixed(2) + 's  ' + event.label, onclick: () => { pause(); draw(event.time); }
      }))),
      plan.notes.map(text => h('p', { class: 'direction-note small', text })),
      h('p', { class: 'small', text: msg('仅更新本镜舞台草稿，应用后可撤销。回写时才会修改作品。') })));
  modal.append(body, h('div', { class: 'direction-controls' }, play, toggle, slider, clock),
    h('div', { class: 'direction-actions' },
      h('button', { type: 'button', text: msg('取消'), onclick: () => modal.close() }),
      h('button', { type: 'button', class: 'primary', text: msg('应用到舞台草稿'), onclick: () => {
        modal.close();
        if (active()) apply(plan);
      } })));
  modal.addEventListener('close', () => {
    pause();
    pipeline?.gl.getExtension('WEBGL_lose_context')?.loseContext();
    modal.remove();
  }, { once: true });
  document.body.append(modal);
  modal.showModal();
  draw(0);
  if (pipeline && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) start();
}

export function stageDirectionPanel({ stage, shot, actorId, api, projectId, episode, seq, text, remember, active, stop, init, render, apply }) {
  const input = h('textarea', { class: 'st-dark-textarea', rows: 3, maxLength: 500, value: text,
    placeholder: msg('用两秒向前走两步，中景跟拍，第 3 秒切到特写'), 'aria-label': msg('走位和运镜指令'),
    oninput: () => remember(input.value) });
  const feedback = h('div', { class: 'st-dark-sub', role: 'status' });
  const current = () => input.isConnected && active();
  function preview(instruction, note = '') {
    if (!current()) return;
    const plan = planStageDirection({ stage, shot, instruction, actorId: instruction ? actorId : '' });
    feedback.textContent = plan.ok ? '' : plan.summary;
    if (!plan.ok) return;
    stop();
    showPreview({ plan, source: instruction, render, init, apply, active: current, note });
  }
  const adviser = h('button', { type: 'button', class: 'st-dark-btn', text: msg('用 Cindy 理解'), onclick: async () => {
    const instruction = input.value.trim();
    const stillCurrent = () => current() && input.value.trim() === instruction;
    adviser.disabled = true;
    feedback.textContent = msg('等待 Cindy 理解指令，完成后先预演。也可直接用本地预演。');
    try {
      const result = await askDirector({ api, projectId, episode, area: 'stage', seq, instruction, active: stillCurrent });
      if (!stillCurrent()) return;
      if (!result?.instruction?.trim()) throw new Error(msg('未收到有效的走位指令。'));
      preview(result.instruction, result.note);
    } catch (err) {
      if (stillCurrent()) feedback.textContent = (err.message || msg('Cindy 暂不可用。')) + msg(' 可改用本地预演。');
    } finally {
      adviser.disabled = false;
      if (!stillCurrent()) feedback.textContent = '';
    }
  } });
  return h('div', { class: 'st-dark-card stack' },
    h('b', { class: 'small', text: msg('一句话编排走位与运镜') }),
    h('span', { class: 'st-dark-sub', text: msg('支持一人直线走跑、推拉、跟拍和一次切镜。指令未写姓名时使用下方选中的演员。') }),
    input,
    h('div', { class: 'st-chip-wrap' },
      h('button', { type: 'button', class: 'st-dark-primary-btn', text: msg('本地预演'), onclick: () => preview(input.value.trim()) }),
      h('button', { type: 'button', class: 'st-dark-btn', text: msg('按分镜建议'), onclick: () => preview('') }), adviser),
    feedback);
}
