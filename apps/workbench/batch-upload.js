import { msg } from './i18n.js';
// Unified batch media uploader: slot-matrix form, folder pick/drop, local path scan, and ZIP unpack.
import { h, api, apiRaw, opId, toast, showError, USE_LABEL } from './dom.js';

const MEDIA_EXT = {
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image',
  mp4: 'video', mov: 'video', webm: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio'
};
const MAX_LOCAL_SIZE = 2 * 1024 ** 3; // matches MAX_BYTES.video

function fileExt(name) {
  return (String(name || '').split('.').at(-1) || '').toLowerCase();
}

function guessKind(name, fallback = null) {
  return MEDIA_EXT[fileExt(name)] ?? fallback;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

// Walk dropped DataTransferItem directories cleanly in browsers.
async function collectDroppedFiles(dataTransfer) {
  const files = [];
  const items = [...(dataTransfer?.items ?? [])];
  const entries = items.map(it => it.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) {
    return [...(dataTransfer?.files ?? [])].map(file => ({
      file,
      relPath: file.webkitRelativePath || file.name
    }));
  }
  async function walk(entry, prefix = '') {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      if (!file.name.startsWith('.') && !file.name.startsWith('._')) {
        files.push({ file, relPath: prefix ? `${prefix}/${file.name}` : file.name });
      }
      return;
    }
    if (entry.isDirectory) {
      if (entry.name.startsWith('.') || entry.name === '__MACOSX') return;
      const reader = entry.createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child, nextPrefix);
      }
    }
  }
  for (const entry of entries) await walk(entry, '');
  return files;
}

// Client-side mirror of server path + filename slot inference.
function inferSlotMatch({ relPath, kind, slots, preferredEpisode = 1 }) {
  const clean = String(relPath || '').replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  const dirs = parts.slice(0, -1);
  const base = (parts.at(-1) || '').replace(/\.[^.]+$/, '');
  const fullHint = dirs.join('/') + '/' + base;

  const assetSlots = slots.filter(s => s.address.asset);
  if (assetSlots.length) {
    const uniqueNames = [...new Set(assetSlots.map(s => s.address.asset))].sort((a, b) => b.length - a.length);
    const hitName = uniqueNames.find(n => dirs.some(seg => seg === n || seg.includes(n)))
      ?? uniqueNames.find(n => base === n || base.includes(n));
    if (hitName) {
      let wantedUse = null;
      if (kind === 'audio') wantedUse = 'voice_sample';
      else if (kind === 'image') {
        wantedUse = /(?:多视图|三视图|四视图|设定图|sheet)/iu.test(fullHint) ? 'sheet' : 'portrait';
      }
      const match = assetSlots.find(s => s.address.asset === hitName && s.use === wantedUse)
        ?? (kind === 'image' ? assetSlots.find(s => s.address.asset === hitName && s.use === 'portrait') : null);
      if (match) return match.slotKey;
    }
  }

  const shotSlots = slots.filter(s => s.address.shot != null);
  if (shotSlots.length) {
    const epM = /(?:^|[/_\s-])(?:e|ep|episode|第\s*)0*(\d{1,3})\s*集?/iu.exec(fullHint);
    const ep = epM ? Number(epM[1]) : preferredEpisode;
    const shotM = /(?:shot|s|镜(?:头)?|第)[\s_-]*0*(\d{1,4})|^0*(\d{1,4})(?:[_\s-]|$)/iu.exec(base);
    const seq = shotM ? Number(shotM[1] ?? shotM[2]) : null;
    if (seq != null) {
      const wantedUse = kind === 'video' ? 'video' : kind === 'audio' ? 'voice' : 'first_frame';
      const hit = shotSlots.find(s => Number(s.address.episode) === Number(ep) && Number(s.seq) === seq && s.use === wantedUse)
        ?? shotSlots.find(s => Number(s.seq) === seq && s.use === wantedUse);
      if (hit) return hit.slotKey;
    }
  }
  return null;
}

function acceptsKind(use, kind) {
  if (use === 'video') return kind === 'video';
  if (use === 'voice' || use === 'voice_sample') return kind === 'audio';
  return kind === 'image';
}

function acceptAttrForUse(use) {
  if (use === 'video') return '.mp4,.mov,.webm';
  if (use === 'voice' || use === 'voice_sample') return '.mp3,.wav,.m4a';
  return '.png,.jpg,.jpeg,.webp';
}

function buildRowsAndSlots({ mode, episode, assetData, episodeData }) {
  const rows = [];
  const slots = [];
  const pid = assetData.projectId ?? episodeData?.projectId ?? '';
  const mediaPrefix = `/api/projects/${encodeURIComponent(pid)}/media`;

  if (mode === 'assets') {
    for (const a of (assetData.assets ?? []).filter(x => x && x.type !== 'style')) {
      const useList = a.type === 'character' ? ['portrait', 'sheet', 'voice_sample'] : ['portrait'];
      const rowSlots = useList.map(use => {
        const u = a.uses?.[use];
        const acc = u?.accepted && u.versions?.find(v => v.id === u.accepted);
        const slotKey = `asset:${a.name}:${use}`;
        const slot = {
          slotKey,
          label: `${a.name} · ${USE_LABEL[use] || use}`,
          use,
          address: { asset: a.name, use },
          existingThumb: acc?.id ? `${mediaPrefix}/${encodeURIComponent(acc.id)}/file` : null,
          existingKind: acc?.kind ?? null,
          hasAccepted: Boolean(acc),
          item: null,
          status: 'idle',
          error: ''
        };
        slots.push(slot);
        return slot;
      });
      rows.push({
        rowKey: a.name,
        title: a.name,
        subtitle: a.type === 'character' ? msg('角色') : msg('场景'),
        missingAny: rowSlots.some(s => !s.hasAccepted),
        slots: rowSlots
      });
    }
  } else {
    for (const s of (episodeData?.shots ?? [])) {
      const useList = ['first_frame', 'video', 'voice'];
      const rowSlots = useList.map(use => {
        const u = s.uses?.[use];
        const acc = u?.accepted && u.versions?.find(v => v.id === u.accepted);
        const slotKey = `shot:${episode}:${s.id}:${use}`;
        const slot = {
          slotKey,
          seq: s.seq,
          label: msg`第 ${s.seq} 镜 · ${USE_LABEL[use] || use}`,
          use,
          address: { episode, shot: s.id, use },
          existingThumb: acc?.id ? `${mediaPrefix}/${encodeURIComponent(acc.id)}/file` : null,
          existingKind: acc?.kind ?? null,
          hasAccepted: Boolean(acc),
          item: null,
          status: 'idle',
          error: ''
        };
        slots.push(slot);
        return slot;
      });
      rows.push({
        rowKey: s.id,
        title: `#${s.seq}`,
        subtitle: s.shot?.scene || '',
        missingAny: rowSlots.some(sl => sl.use !== 'voice' && !sl.hasAccepted),
        slots: rowSlots
      });
    }
  }
  return { rows, slots };
}

export async function openBatchUploadDialog({ project, mode = 'assets', episode = 1, onDone } = {}) {
  const pid = project.projectId;
  const prefix = `/projects/${encodeURIComponent(pid)}`;
  const [assetData, episodeData] = await Promise.all([
    api(`${prefix}/media/assets`),
    mode === 'storyboard' ? api(`${prefix}/media/episodes/${episode}`).catch(() => ({ shots: [] })) : Promise.resolve(null)
  ]);

  const { rows, slots } = buildRowsAndSlots({ mode, episode, assetData, episodeData });
  if (!slots.length) {
    toast(mode === 'assets' ? msg('还没有角色或场景设定，请先建立设定库') : msg('本集还没有镜头，请先生成或创建分镜'));
    return;
  }

  const slotByKey = new Map(slots.map(s => [s.slotKey, s]));
  const pool = []; // Unmatched or user-parked items
  const objectUrls = [];
  let selectedPoolId = null;
  let onlyMissing = false;
  let busy = false;
  let scanPathVal = '';
  let zipBusy = false;

  const dialog = h('dialog', { class: 'modal batch-modal' });
  const body = h('div', { class: 'stack' });
  dialog.append(body);

  const cleanup = () => {
    for (const url of objectUrls) {
      try { URL.revokeObjectURL(url); } catch {}
    }
    objectUrls.length = 0;
  };
  dialog.addEventListener('close', () => { cleanup(); dialog.remove(); });

  const makeItemPreview = (kind, file, previewUrl) => {
    if (previewUrl) return previewUrl;
    if (file) {
      const u = URL.createObjectURL(file);
      objectUrls.push(u);
      return u;
    }
    return null;
  };

  const assignToSlot = (slot, item) => {
    if (!acceptsKind(slot.use, item.kind)) {
      toast(msg`${item.name}（${item.kind}）不匹配「${slot.label}」格式`);
      return false;
    }
    if (slot.item) pool.push(slot.item);
    slot.item = item;
    slot.status = 'ready';
    slot.error = '';
    slot.operationId = opId();
    const pIdx = pool.findIndex(x => x.id === item.id);
    if (pIdx >= 0) pool.splice(pIdx, 1);
    if (selectedPoolId === item.id) selectedPoolId = null;
    return true;
  };

  const ingestEntries = (entries) => {
    let matchedCount = 0;
    let poolCount = 0;
    for (const raw of entries) {
      const kind = raw.kind || guessKind(raw.name);
      if (!kind) continue;
      if (raw.file && (!raw.file.size || raw.file.size > MAX_LOCAL_SIZE)) continue;
      const item = {
        id: opId(),
        name: raw.name,
        relPath: raw.relPath || raw.name,
        kind,
        size: raw.size ?? raw.file?.size ?? 0,
        source: raw.source, // { type: 'file', file } | { type: 'zip', zipId, entryKey } | { type: 'path', path }
        preview: makeItemPreview(kind, raw.file, raw.previewUrl)
      };
      const targetKey = (raw.suggestedKey && slotByKey.has(raw.suggestedKey) ? raw.suggestedKey : null)
        ?? inferSlotMatch({ relPath: item.relPath, kind, slots, preferredEpisode: episode });
      const slot = targetKey ? slotByKey.get(targetKey) : null;
      if (slot && !slot.item && acceptsKind(slot.use, kind)) {
        assignToSlot(slot, item);
        matchedCount++;
      } else {
        pool.push(item);
        poolCount++;
      }
    }
    if (!matchedCount && !poolCount) toast(msg('没有发现可用图片、视频或音频文件'));
    else toast(msg`已载入 ${matchedCount + poolCount} 份素材（自动匹配 ${matchedCount} 项${poolCount ? msg`，待手动分配 ${poolCount} 项` : ''}）`);
  };

  const handleZipFile = async file => {
    if (!file || zipBusy || busy) return;
    zipBusy = true;
    renderDialog();
    try {
      const res = await apiRaw(`${prefix}/media/unpack-zip?filename=${encodeURIComponent(file.name)}`, file);
      const entries = (res.entries ?? []).map(e => {
        let suggestedKey = null;
        if (e.suggested?.asset) suggestedKey = `asset:${e.suggested.asset}:${e.suggested.use}`;
        else if (e.suggested?.shot != null) suggestedKey = `shot:${e.suggested.episode}:${e.suggested.shot}:${e.suggested.use}`;
        return {
          name: e.name,
          relPath: e.relPath,
          kind: e.kind,
          size: e.size,
          previewUrl: e.previewUrl,
          suggestedKey,
          source: { type: 'zip', zipId: res.zipId, entryKey: e.entryKey }
        };
      });
      ingestEntries(entries);
      if (res.skipped?.length) toast(msg`压缩包另有 ${res.skipped.length} 份非媒体文件已跳过`);
    } catch (e) {
      showError(e);
    } finally {
      zipBusy = false;
      renderDialog();
    }
  };

  const handlePickedFiles = async fileList => {
    const normal = [];
    const zips = [];
    for (const file of fileList) {
      if (file.name.startsWith('.') || file.name.startsWith('._')) continue;
      if (fileExt(file.name) === 'zip') zips.push(file);
      else if (guessKind(file.name)) normal.push({ file, name: file.name, relPath: file.webkitRelativePath || file.name, source: { type: 'file', file } });
    }
    if (normal.length) {
      ingestEntries(normal);
      renderDialog();
    }
    for (const z of zips) await handleZipFile(z);
  };

  const handleScanLocalDir = async () => {
    const dirPath = scanPathVal.trim();
    if (!dirPath || busy) return;
    busy = true;
    renderDialog();
    try {
      const res = await api(`${prefix}/kickoff/scan`, { method: 'POST', body: { dirPath } });
      const entries = (res.supplied ?? []).map(item => ({
        name: item.name,
        relPath: item.path,
        kind: item.kind,
        size: item.size,
        source: { type: 'path', path: item.path }
      }));
      ingestEntries(entries);
    } catch (e) {
      showError(e);
    } finally {
      busy = false;
      renderDialog();
    }
  };

  const uploadSingleSlot = async slot => {
    const item = slot.item;
    if (!item || slot.status === 'done') return;
    slot.status = 'uploading';
    slot.error = '';
    renderDialog();
    try {
      if (item.source.type === 'file') {
        const qs = new URLSearchParams({
          ...(slot.address.asset ? { asset: slot.address.asset } : { episode: String(slot.address.episode), shot: String(slot.address.shot) }),
          use: slot.use,
          filename: item.name,
          operationId: slot.operationId
        });
        await apiRaw(`${prefix}/media/attach-raw?${qs.toString()}`, item.source.file);
      } else if (item.source.type === 'path') {
        await api(`${prefix}/media/attach`, {
          method: 'POST',
          body: { ...slot.address, use: slot.use, path: item.source.path, filename: item.name, operationId: slot.operationId }
        });
      }
      slot.status = 'done';
    } catch (e) {
      slot.status = 'error';
      slot.error = e.message;
    }
    renderDialog();
  };

  const submitAll = async () => {
    if (busy || zipBusy) return;
    const pending = slots.filter(s => s.item && s.status !== 'done');
    if (!pending.length) { toast(msg('还没有待上传的新素材')); return; }
    busy = true;
    renderDialog();

    // 1. Group zip-staged entries by zipId and commit efficiently on server
    const zipGroups = new Map();
    const directSlots = [];
    for (const s of pending) {
      if (s.item.source.type === 'zip') {
        const list = zipGroups.get(s.item.source.zipId) ?? [];
        list.push(s);
        zipGroups.set(s.item.source.zipId, list);
      } else {
        directSlots.push(s);
      }
    }

    for (const [zipId, groupSlots] of zipGroups.entries()) {
      for (const s of groupSlots) s.status = 'uploading';
      renderDialog();
      try {
        const res = await api(`${prefix}/media/commit-zip`, {
          method: 'POST',
          body: {
            zipId,
            items: groupSlots.map(s => ({
              entryKey: s.item.source.entryKey,
              ...s.address,
              use: s.use,
              operationId: s.operationId
            }))
          }
        });
        for (const r of res.results ?? []) {
          const match = groupSlots.find(s => String(s.item.source.entryKey) === String(r.entryKey));
          if (!match) continue;
          if (r.ok) match.status = 'done';
          else { match.status = 'error'; match.error = r.error || msg('导入失败'); }
        }
      } catch (e) {
        for (const s of groupSlots) { s.status = 'error'; s.error = e.message; }
      }
      renderDialog();
    }

    // 2. Run direct uploads with 3-way concurrency
    let idx = 0;
    const worker = async () => {
      while (idx < directSlots.length) {
        const cur = directSlots[idx++];
        await uploadSingleSlot(cur);
      }
    };
    await Promise.all([worker(), worker(), worker()]);

    busy = false;
    const failCount = slots.filter(s => s.status === 'error').length;
    const doneCount = slots.filter(s => s.status === 'done').length;
    if (failCount === 0 && doneCount > 0) {
      toast(msg`已批量导入并采纳 ${doneCount} 份素材`);
      dialog.close();
      await onDone?.();
    } else {
      if (doneCount > 0) await onDone?.();
      toast(failCount ? msg`成功 ${doneCount} 项，失败 ${failCount} 项（可单独重试）` : msg('导入完成'));
      renderDialog();
    }
  };

  function thumbNode(src, kind, alt) {
    if (!src) return h('div', { class: 'batch-thumb-empty', text: kind === 'audio' ? msg('音频') : kind === 'video' ? msg('视频') : msg('图片') });
    if (kind === 'video') return h('video', { class: 'batch-thumb', src, muted: true, playsInline: true });
    if (kind === 'audio') return h('div', { class: 'batch-thumb-audio', text: '🎵 ' + alt });
    return h('img', { class: 'batch-thumb', src, alt, loading: 'lazy' });
  }

  function slotCell(slot) {
    const selectedPool = selectedPoolId ? pool.find(x => x.id === selectedPoolId) : null;
    const canDropPool = selectedPool && acceptsKind(slot.use, selectedPool.kind);
    const cell = h('div', {
      class: 'batch-slot'
        + (slot.item ? ' has-new' : slot.hasAccepted ? ' has-old' : '')
        + (canDropPool ? ' is-target' : '')
        + (slot.status === 'done' ? ' is-done' : slot.status === 'error' ? ' is-error' : ''),
      tabindex: '0'
    });

    const picker = h('input', { type: 'file', hidden: true, accept: acceptAttrForUse(slot.use) });
    picker.onchange = () => {
      const f = picker.files?.[0];
      if (!f) return;
      const kind = guessKind(f.name);
      if (!kind || !acceptsKind(slot.use, kind)) { toast(msg`格式不符，需要${USE_LABEL[slot.use] || slot.use}`); return; }
      assignToSlot(slot, {
        id: opId(), name: f.name, relPath: f.name, kind, size: f.size,
        source: { type: 'file', file: f }, preview: makeItemPreview(kind, f)
      });
      renderDialog();
    };

    cell.addEventListener('dragover', e => { e.preventDefault(); cell.classList.add('is-dragover'); });
    cell.addEventListener('dragleave', () => cell.classList.remove('is-dragover'));
    cell.addEventListener('drop', async e => {
      e.preventDefault();
      e.stopPropagation();
      cell.classList.remove('is-dragover');
      const pidDrag = e.dataTransfer?.getData('text/ob-pool-id');
      if (pidDrag) {
        const hit = pool.find(x => x.id === pidDrag);
        if (hit && assignToSlot(slot, hit)) renderDialog();
        return;
      }
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      const kind = guessKind(f.name);
      if (!kind || !acceptsKind(slot.use, kind)) { toast(msg`格式不符，需要${USE_LABEL[slot.use] || slot.use}`); return; }
      assignToSlot(slot, {
        id: opId(), name: f.name, relPath: f.name, kind, size: f.size,
        source: { type: 'file', file: f }, preview: makeItemPreview(kind, f)
      });
      renderDialog();
    });

    const pickOrAssign = () => {
      if (busy) return;
      if (selectedPool) {
        if (assignToSlot(slot, selectedPool)) renderDialog();
        return;
      }
      picker.click();
    };

    const head = h('div', { class: 'row between batch-slot-head' },
      h('span', { class: 'small', text: USE_LABEL[slot.use] || slot.use }),
      slot.item
        ? h('button', {
          type: 'button', class: 'link small', disabled: busy || slot.status === 'done', text: msg('清空'),
          onclick: e => { e.stopPropagation(); pool.push(slot.item); slot.item = null; slot.status = 'idle'; slot.error = ''; renderDialog(); }
        })
        : h('span', { class: 'badge ' + (slot.hasAccepted ? 'ok' : ''), text: slot.hasAccepted ? msg('已有') : msg('待补') }));

    let preview;
    if (slot.item) {
      preview = thumbNode(slot.item.preview, slot.item.kind, slot.item.name);
    } else if (slot.existingThumb) {
      preview = thumbNode(slot.existingThumb, slot.existingKind || 'image', slot.label);
    } else {
      preview = h('div', { class: 'batch-slot-placeholder', text: canDropPool ? msg('点击填入此项') : msg('点击或拖入文件') });
    }

    const footText = slot.status === 'uploading' ? msg('上传中…')
      : slot.status === 'done' ? msg('✓ 已导入采纳')
      : slot.status === 'error' ? `✗ ${slot.error}`
      : slot.item ? `${slot.item.name}${slot.item.size ? ` (${formatBytes(slot.item.size)})` : ''}` : '';

    cell.append(...[
      picker,
      head,
      h('div', { class: 'batch-slot-media clickable', onclick: pickOrAssign }, preview),
      footText ? h('div', { class: 'batch-slot-foot small ' + (slot.status === 'error' ? 'bad-text' : slot.status === 'done' ? 'ok-text' : 'muted'), text: footText }) : null
    ].filter(Boolean));
    return cell;
  }

  function renderDialog() {
    const readyCount = slots.filter(s => s.item && s.status !== 'done').length;
    const doneCount = slots.filter(s => s.status === 'done').length;
    const shownRows = onlyMissing ? rows.filter(r => r.missingAny) : rows;

    const multiPicker = h('input', { type: 'file', hidden: true, multiple: true, accept: '.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.mp3,.wav,.m4a,.zip' });
    multiPicker.onchange = () => { if (multiPicker.files?.length) handlePickedFiles(multiPicker.files); };

    const dirPicker = h('input', { type: 'file', hidden: true, multiple: true });
    dirPicker.setAttribute('webkitdirectory', '');
    dirPicker.onchange = () => { if (dirPicker.files?.length) handlePickedFiles(dirPicker.files); };

    const zipPicker = h('input', { type: 'file', hidden: true, accept: '.zip' });
    zipPicker.onchange = () => { if (zipPicker.files?.[0]) handleZipFile(zipPicker.files[0]); };

    const dropzone = h('div', { class: 'batch-dropzone stack' },
      h('div', { class: 'row between' },
        h('div', { class: 'stack' },
          h('b', { text: zipBusy ? msg('正在解析压缩包…') : msg('拖入多个文件、整个文件夹，或 .zip 压缩包（按文件夹名/文件名自动归位）') }),
          h('small', { class: 'muted', text: mode === 'assets'
            ? msg('命名推荐：「角色名/定妆照.png」「角色名_多视图.png」「角色名_声音.wav」；或直接拖拽到下方对应角色格子。')
            : msg('命名推荐：「E01/03.mp4」「第3镜_首帧.png」；或直接拖拽到下方对应镜头格子。') })),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'small', disabled: busy || zipBusy, text: msg('选择多文件'), onclick: () => multiPicker.click() }),
          h('button', { type: 'button', class: 'small', disabled: busy || zipBusy, text: msg('选择文件夹'), onclick: () => dirPicker.click() }),
          h('button', { type: 'button', class: 'small', disabled: busy || zipBusy, text: zipBusy ? msg('解包中…') : msg('上传 .zip 包'), onclick: () => zipPicker.click() }))),
      multiPicker, dirPicker, zipPicker);

    dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('is-dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
    dropzone.addEventListener('drop', async e => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const items = await collectDroppedFiles(e.dataTransfer);
      const normal = [];
      const zips = [];
      for (const it of items) {
        if (fileExt(it.file.name) === 'zip') zips.push(it.file);
        else if (guessKind(it.file.name)) normal.push({ ...it, name: it.file.name, source: { type: 'file', file: it.file } });
      }
      if (normal.length) { ingestEntries(normal); renderDialog(); }
      for (const z of zips) await handleZipFile(z);
    });

    const scanInput = h('input', {
      type: 'text', value: scanPathVal,
      placeholder: msg('输入本机绝对路径（例如 ~/Downloads/角色素材），大文件不经过浏览器直接导入')
    });
    scanInput.oninput = () => { scanPathVal = scanInput.value; };
    const localDirScan = h('details', { class: 'small' },
      h('summary', { class: 'muted', text: msg('本机路径扫描导入（适合 >20MB 大视频或本机文件夹零上传直挂）') }),
      h('div', { class: 'row tool-path-row' },
        scanInput,
        h('button', { type: 'button', class: 'small', disabled: busy, text: msg('扫描并填入'), onclick: handleScanLocalDir })));

    const poolBox = pool.length ? h('section', { class: 'batch-pool stack' },
      h('div', { class: 'row between' },
        h('b', { class: 'small', text: msg`待分配素材（${pool.length} 项）— 点选一项再点下方空白格子即可放入` }),
        selectedPoolId ? h('button', { type: 'button', class: 'link small', text: msg('取消选中'), onclick: () => { selectedPoolId = null; renderDialog(); } }) : null),
      h('div', { class: 'batch-pool-list' }, pool.map(item => {
        const card = h('button', {
          type: 'button',
          class: 'batch-pool-item' + (selectedPoolId === item.id ? ' is-selected' : ''),
          draggable: 'true',
          onclick: () => { selectedPoolId = selectedPoolId === item.id ? null : item.id; renderDialog(); }
        }, thumbNode(item.preview, item.kind, item.name), h('span', { class: 'small', text: item.name }));
        card.addEventListener('dragstart', e => { e.dataTransfer?.setData('text/ob-pool-id', item.id); });
        return card;
      }))) : null;

    const matrix = h('div', { class: 'batch-matrix stack' },
      shownRows.length ? shownRows.map(row => h('div', { class: 'batch-row' },
        h('div', { class: 'batch-row-label' }, h('b', { text: row.title }), row.subtitle ? h('small', { class: 'muted', text: row.subtitle }) : null),
        h('div', { class: 'batch-row-slots' }, row.slots.map(slotCell))))
        : h('div', { class: 'empty', text: msg('所有项都已配齐！取消勾选「只看缺失项」可查看或替换已有素材。') }));

    const onlyMissingBox = h('input', { type: 'checkbox', class: 'check', checked: onlyMissing });
    onlyMissingBox.onchange = () => { onlyMissing = onlyMissingBox.checked; renderDialog(); };

    body.replaceChildren(...[
      h('div', { class: 'row between' },
        h('div', {},
          h('h2', { text: mode === 'assets' ? msg('批量配齐设定图与音频') : msg`批量上传第 ${episode} 集镜头素材` }),
          h('small', { class: 'muted', text: msg('个人工作台导入的素材将直接生效并自动采纳。') })),
        h('div', { class: 'row' },
          h('label', { class: 'row small' }, onlyMissingBox, msg('只看缺失项')),
          h('button', { type: 'button', disabled: busy, text: msg('关闭'), onclick: () => dialog.close() }))),
      dropzone,
      localDirScan,
      poolBox,
      matrix,
      h('div', { class: 'row between' },
        h('small', { class: 'muted', text: doneCount ? msg`本轮已导入 ${doneCount} 项` : msg`待导入 ${readyCount} 项` }),
        h('div', { class: 'row' },
          h('button', {
            type: 'button', class: 'primary',
            disabled: busy || zipBusy || !readyCount,
            text: busy ? msg('正在批量导入…') : msg`确认上传并采纳（${readyCount}）`,
            onclick: submitAll
          })))
    ].filter(Boolean));
  }

  renderDialog();
  document.body.append(dialog);
  dialog.showModal();
}
