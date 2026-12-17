import { msg } from './i18n.js';
import { openBatchUploadDialog } from './batch-upload.js';
import { opId } from './dom.js';

const extensions = {
  text: ['txt', 'md', 'fountain'], image: ['png', 'jpg', 'jpeg', 'webp'],
  video: ['mp4', 'mov', 'webm'], audio: ['mp3', 'wav', 'm4a']
};
const limit = 20 * 1024 * 1024;

export async function importWizard(project, { h, api, fileBase64 }) {
  const prefix = '/projects/' + encodeURIComponent(project.projectId);
  const page = h('section', { class: 'stack import-wizard' });
  const library = await api(prefix + '/media/assets');
  const episodes = [...new Set([1, ...project.episodeNumbers])];
  const boards = await Promise.all(episodes.map(no => api(prefix + '/content/storyboard?episode=' + no)));
  const pick = h('input', { type: 'file', multiple: true, accept: Object.values(extensions).flat().map(e => '.' + e).join(',') });
  const paste = h('textarea', { rows: 4, placeholder: msg('也可以在这里粘贴剧本正文') });
  const name = h('input', { value: msg('剧本.txt'), 'aria-label': msg('原稿文件名') });
  const savedSelect = h('select', { multiple: true, 'aria-label': msg('选择已上传素材') },
    library.supplied.map(item => h('option', { value: item.id, text: item.name })));
  const note = h('p', { role: 'status', class: 'muted' });
  const rows = [];
  let stage = 1;
  let busy = false;

  function destinations(kind) {
    if (kind === 'text') return [{ label: msg('保存作者原稿') }];
    const out = [{ label: msg('保存到自带素材库，稍后分配') }];
    for (const a of library.assets) {
      if (kind === 'image') {
        out.push({ label: a.name + (a.type === 'character' ? msg(' · 定妆照') : msg(' · 参考图')), asset: a.name, use: 'portrait' });
        if (a.type === 'character') out.push({ label: a.name + msg(' · 多视图'), asset: a.name, use: 'sheet' });
      }
      if (kind === 'audio' && a.type === 'character') out.push({ label: a.name + msg(' · 声音样本'), asset: a.name, use: 'voice_sample' });
    }
    const [use, label] = { image: ['first_frame',msg('首帧')], video: ['video',msg('镜头视频')], audio: ['voice',msg('配音')] }[kind];
    for (const board of boards) for (const shot of board.accepted?.value?.shots || [])
      out.push({ label: msg`第 ${board.episode} 集第 ${shot.seq} 镜 · ${label}`, episode: board.episode, shot: shot.id, use });
    return out;
  }

  function buildRows() {
    const source = [...pick.files].map(file => ({ file, name: file.name }));
    if (paste.value.trim()) source.push({ file: new File([paste.value], name.value.trim(), { type: 'text/plain' }), name: name.value.trim() });
    for (const opt of savedSelect.selectedOptions) {
      const item = library.supplied.find(entry => entry.id === opt.value);
      source.push({ stored: item, name: item.name });
    }
    if (!source.length) throw Error(msg('请先选择文件或粘贴剧本。'));
    const prepared = source.map(row => {
      const ext = row.name.split('.').at(-1).toLowerCase();
      const kind = row.stored?.kind || Object.keys(extensions).find(k => extensions[k].includes(ext));
      if (!kind || !row.name) throw Error(msg('请选择支持的文件格式：') + row.name);
      if (row.file && (!row.file.size || row.file.size > limit)) throw Error(row.name + msg(' 为空或超过 20 MB。大文件可在聊天中提供 Mac 上的文件路径。'));
      const options = destinations(kind);
      const matches = options.filter(x => x.asset && row.name.includes(x.asset) &&
        (x.use !== 'sheet' || /多视图/.test(row.name)) && (x.use !== 'portrait' || !/多视图/.test(row.name)));
      return { ...row, kind, options, index: matches.length === 1 ? options.indexOf(matches[0]) : 0,
        episode: '', operation: opId(), done: false };
    });
    rows.splice(0, rows.length, ...prepared);
  }

  function choose() {
    if (stage === 1) {
      page.append(
        h('div', { class: 'card flat row between import-batch' },
          h('div', { class: 'stack' },
            h('b', { text: msg('批量导入') }),
            h('small', { class: 'muted', text: msg('支持按角色/镜头矩阵表单点选、整文件夹拖入、.zip 压缩包解包与本机路径扫描。') })),
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'small', text: msg('批量配齐设定素材'), onclick: () => openBatchUploadDialog({ project, mode: 'assets' }) }),
            h('button', { type: 'button', class: 'small', text: msg('批量传第 1 集镜头'), onclick: () => openBatchUploadDialog({ project, mode: 'storyboard', episode: 1 }) }))),
        h('label', { class: 'import-picker' }, h('b', { text: msg('选择剧本、图片、视频或音频') }), h('span', { class: 'muted small', text: msg('可选择多个文件，每份不超过 20 MB') }), pick),
        h('details', {}, h('summary', { text: msg('粘贴剧本正文') }), h('label', {}, msg('原稿文件名'), name), paste));
      if (library.supplied.length) page.append(h('details', {}, h('summary', { text: msg('从已上传的自带素材中选择') }), savedSelect));
      page.append(h('button', { class: 'primary', text: msg('下一步 · 确认归属'), onclick: () => {
        try { buildRows(); stage = 2; paint(); } catch (e) { note.textContent = e.message; }
      } }));
    }
  }

  function editRow(row) {
    const title = h('b', { text: row.name });
    if (row.done) return h('div', { class: 'card flat' }, title, h('p', { text: row.receipt }));
    const target = h('select', { 'aria-label': row.name + msg('的归属'), disabled: busy }, row.options.map((opt, i) =>
      h('option', { value: String(i), text: opt.label, selected: i === row.index })));
    target.onchange = () => { row.index = Number(target.value); row.operation = opId(); };
    const detail = row.kind === 'text' ? h('label', {}, msg('同时作为分集剧本采纳（选填集数）'),
      h('input', { type: 'number', min: 1, step: 1, placeholder: msg('留空只保存原稿'), value: row.episode, disabled: busy,
        oninput: e => { row.episode = e.target.value; row.expected = undefined; row.operation = opId(); } })) : null;
    return h('div', { class: 'card flat stack' }, title, target, detail,
      row.error && h('p', { role: 'alert', text: row.error }));
  }

  async function submit() {
    if (busy) return;
    busy = true;
    paint();
    for (const row of rows.filter(r => !r.done)) {
      row.error = '';
      try {
        const dest = row.options[row.index];
        if (row.kind === 'text') {
          const episode = row.episode ? Number(row.episode) : null;
          if (row.episode && (!Number.isSafeInteger(episode) || episode < 1)) throw Error(msg('请输入正整数集数。'));
          const text = episode ? new TextDecoder('utf-8', { fatal: true }).decode(await row.file.arrayBuffer()) : null;
          if (episode && row.expected === undefined) {
            const current = await api(prefix + '/content/episode?episode=' + episode);
            if (current.accepted) throw Error(msg('该集已有已采纳剧本。可留空保存原稿，再到剧本页比较并修订。'));
            row.expected = null;
          }
          await api(prefix + '/originals', { method: 'POST', body: { name: row.name, base64: await fileBase64(row.file) } });
          row.receipt = msg('原稿已锁定保存');
          if (episode) {
            const result = await api(prefix + '/content/episode?episode=' + episode, { method: 'POST',
              body: { text, expectedBase: row.expected, operationId: row.operation } });
            row.receipt += msg` · 第 ${episode} 集剧本` + (result.autoApproved ? msg('已采纳') : msg('已保存为候选'));
          }
        } else if (!dest.use) {
          if (!row.stored) await api(prefix + '/imports', { method: 'POST', body: { name: row.name, base64: await fileBase64(row.file) } });
          row.receipt = msg('已保存到自带素材库，可随时分配。');
        } else {
          const source = row.stored ? { path: project.path + '/' + row.stored.file } : { base64: await fileBase64(row.file) };
          const { label, ...address } = dest;
          const result = await api(prefix + '/media/attach', { method: 'POST', body: { ...address, ...source, filename: row.name, operationId: row.operation } });
          row.receipt = label + (result.duplicate ? msg(' · 已有同一文件') : result.autoApproved ? msg(' · 已采纳') : msg(' · 已保存为候选'));
        }
        row.done = true;
      } catch (e) { row.error = (row.receipt ? row.receipt + '。' : '') + e.message; }
    }
    busy = false;
    if (rows.every(r => r.done)) stage = 3;
    paint();
  }

  function paint() {
    note.textContent = '';
    const titles = [msg('选择已有材料'),msg('确认每份文件的归属'),msg('导入完成')];
    page.replaceChildren(h('small', { class: 'muted', text: msg('导入材料 · ') + stage + ' / 3' }), h('h1', { text: titles[stage - 1] }));
    if (stage === 1) choose();
    else if (stage === 2) {
      page.append(h('p', { text: msg('可以只提交剧本。分配到角色或镜头的素材会作为你选定的版本使用。') }), ...rows.map(editRow),
        h('div', { class: 'row' }, !rows.some(r => r.done || r.receipt) && h('button', { text: msg('上一步'), disabled: busy, onclick: () => { stage = 1; paint(); } }),
          h('button', { class: 'primary', disabled: busy, text: busy ? msg('正在导入…') : rows.some(r => r.error) ? msg('重试未完成项') : msg('确认导入'), onclick: submit })));
    } else {
      page.append(...rows.map(editRow), h('a', { href: '#/p/' + project.projectId + '/plan', text: msg('查看制作单与下一步') }));
    }
    page.append(note);
  }
  paint();
  return page;
}
