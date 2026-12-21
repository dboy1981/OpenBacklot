import { msg } from './i18n.js';
// Per-episode local score. Previewing a take never changes the selected mix.
import { h, api } from './dom.js';
import { suggestSaveToLibrary } from './library-suggest.js';

const styles = {
  auto: msg('跟随分镜'), funk: msg('律动放克'), lofi: msg('舒缓 Lo-Fi'), suspense: msg('悬疑'),
  cinematic: msg('电影感'), electronic: msg('电子舞曲'), guofeng: msg('古风'), piano: msg('抒情钢琴'), upbeat: msg('轻快活力')
};
const label = (text, input) => h('label', { class: 'field' }, text, input);

export function scorePanel(projectId, episode, request = api, suggest = suggestSaveToLibrary) {
  const path = `/projects/${projectId}/score/${episode}`;
  let state, busy = false;
  const badge = h('span', { class: 'badge', hidden: true });
  const suggestion = h('p', { class: 'muted small' });
  const status = h('p', { class: 'small', role: 'status' });
  const refresh = h('button', { class: 'small', text: msg('刷新配乐列表'), hidden: true, onclick: () => load() });
  const style = h('select', { name: 'style' }, Object.entries(styles).map(([value, text]) => h('option', { value, text })));
  const bpm = h('input', { name: 'bpm', type: 'number', inputmode: 'numeric', min: 50, max: 200, step: 1 });
  const duration = h('input', { name: 'duration', type: 'number', inputmode: 'decimal', min: 1, max: 600, step: 'any' });
  const generate = h('button', { type: 'submit', class: 'primary', text: msg('生成试听') });
  const form = h('form', { class: 'score-form', onsubmit: e => {
    e.preventDefault();
    if (!state || busy || !form.reportValidity()) return;
    return load({ mode: 'generate', style: style.value,
      ...(bpm.value ? { bpm: Number(bpm.value) } : {}),
      ...(duration.value ? { duration: Number(duration.value) } : {}) });
  } }, label(msg('风格'), style), label(msg('速度 · BPM'), bpm), label(msg('时长 · 秒'), duration), generate);

  const history = h('select', { 'aria-label': msg('试听版本'), onchange: () => {
    updatePlayer();
    status.hidden = true;
  } });
  const audio = h('audio', { controls: true, preload: 'none', 'aria-label': msg('配乐试听') });
  const download = h('a', { class: 'btn', text: msg('下载 WAV') });
  const downloadMp3 = h('a', { class: 'btn', text: msg('下载 MP3') });
  const level = h('span');
  const volume = h('input', { type: 'range', min: 2, max: 100, step: 1, oninput: updateActions });
  const select = id => load({ mode: 'select', id, expectedSelectedId: state.selectedId,
    volume: id ? Number(volume.value) / 100 : state.volume });
  const apply = h('button', { class: 'primary', onclick: () => select(history.value) });
  const clear = h('button', { text: msg('取消使用'), onclick: () => select(null) });
  const player = h('div', { class: 'score-player stack', hidden: true },
    h('div', { class: 'score-listen' }, history, audio, download, downloadMp3),
    h('div', { class: 'row score-mix' }, h('label', {}, msg('合成音量'), volume, level), apply, clear));
  const note = h('p', { class: 'small muted' });
  const controls = h('fieldset', { class: 'score-controls stack', hidden: true, 'aria-label': msg('本地配乐') },
    suggestion, form, player, note);
  const panel = h('section', { class: 'card flat stack score-panel' },
    h('div', { class: 'row' }, h('h2', { text: msg('本地配乐') }), badge),
    controls, status, refresh);

  function updateActions() {
    const active = Boolean(state.selectedId) && history.value === state.selectedId;
    level.textContent = volume.value + '%';
    apply.textContent = active ? msg('保存音量') : msg('用于本集');
    apply.disabled = active && Number(volume.value) === Math.round(state.volume * 100);
    clear.hidden = !active;
  }

  function updatePlayer() {
    const item = state.items.find(x => x.id === history.value);
    audio.pause();
    player.hidden = !item;
    if (!item) return;
    audio.src = item.url;
    download.href = item.url;
    download.download = msg`第${episode}集-${item.name}-${item.bpm}BPM.wav`;
    downloadMp3.href = item.mp3Url ?? `${item.url}?format=mp3`;
    downloadMp3.download = msg`第${episode}集-${item.name}-${item.bpm}BPM.mp3`;
    updateActions();
  }

  function show(data, previewId) {
    state = data;
    const { items, selectedId, suggestion: s } = data;
    const selected = items.find(x => x.id === selectedId);
    controls.hidden = badge.hidden = false;
    badge.className = 'badge' + (selected ? data.trackConflict || data.stale ? ' warn' : ' ok' : '');
    badge.textContent = selected ? msg`本集已选 · ${selected.name} · ${Math.round(data.volume * 100)}%` : msg('未选用');
    suggestion.textContent = msg`分镜建议 · ${styles[s.style] ?? s.style} · ${s.bpm} BPM · ${s.duration} 秒` + (s.reason ? '　' + s.reason : '');
    bpm.placeholder = msg('自动 ') + s.bpm;
    duration.placeholder = msg('自动 ') + s.duration;
    generate.textContent = items.length ? msg('换一版') : msg('生成试听');
    generate.className = items.length ? '' : 'primary';
    history.replaceChildren(...items.map((item, i) => h('option', { value: item.id,
      text: msg`${item.id === selectedId ? msg('已选 · ') : ''}${i + 1}. ${item.name} · ${item.bpm} BPM · ${item.duration} 秒` })));
    history.value = items.find(x => x.id === previewId)?.id ?? selected?.id ?? items[0]?.id ?? '';
    volume.value = String(Math.round(data.volume * 100));
    updatePlayer();
    note.textContent = [
      data.trackConflict ? msg('时间轴音乐优先，本集选曲暂不生效。') : '',
      data.stale ? msg('分镜或剪辑时长有变，建议重新配乐。') : '',
      s.hasDialogue ? msg('本集有对白，建议调低合成音量。') : '',
      data.trackConflict ? msg('可先试听并保存选曲。') : msg('速度和时长留空可跟随分镜。选用后在下次合成时生效，已有成片保持不变。')
    ].filter(Boolean).join(' ');
  }

  async function load(body) {
    if (busy) return;
    busy = controls.disabled = refresh.hidden = true;
    status.hidden = false;
    status.textContent = !body ? msg('正在读取配乐…') : body.mode === 'generate' ? msg('正在本机生成配乐…') : msg('正在保存…');
    try {
      const data = await request(path, body ? { method: 'POST', body } : undefined);
      show(data, body?.mode === 'generate' ? data.item.id : body?.mode === 'select' ? history.value : null);
      status.hidden = !body;
      status.textContent = !body ? '' : body.mode === 'generate' ? msg('新版本可试听，本集设置未变。')
        : body.id ? msg('已保存本集配乐。') : msg('已取消使用，试听版本已保留。');
      const chosen = body?.mode === 'select' && body.id ? data.items.find(x => x.id === body.id) : null;
      // Offering to keep the track must never disturb the saved selection.
      if (chosen?.file && suggest) try {
        suggest({
          key: 'score:' + chosen.id,
          text: msg('已用于本集。把这段配乐收藏起来，其他作品也能直接用。'),
          body: { path: chosen.file, category: 'bgm', name: `${chosen.name}-${chosen.bpm}BPM.wav`, tags: [styles[chosen.style] ?? chosen.style].filter(Boolean) }
        });
      } catch {}
    } catch (err) {
      status.textContent = msg('配乐操作未完成。') + err.message;
      refresh.hidden = false;
    } finally {
      busy = controls.disabled = false;
    }
  }

  load();
  return panel;
}
