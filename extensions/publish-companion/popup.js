const serviceInput = document.getElementById('service-url');
const refreshBtn = document.getElementById('btn-refresh');
const jobsList = document.getElementById('jobs-list');
const jobCount = document.getElementById('job-count');
const connDot = document.getElementById('conn-dot');
const serviceMeta = document.getElementById('service-meta');
const recordPanel = document.getElementById('record-panel');
const recordTarget = document.getElementById('record-target');
const workUrlInput = document.getElementById('work-url');
const recordBtn = document.getElementById('btn-record');
const recordFeedback = document.getElementById('record-feedback');

let selectedRecordJob = null;

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

function send(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, res => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res?.ok) return reject(new Error(res?.error || '操作失败'));
      resolve(res);
    });
  });
}

function selectForRecord(job) {
  selectedRecordJob = job;
  if (!job || !job.recordId) {
    recordPanel.classList.add('hidden');
    return;
  }
  recordPanel.classList.remove('hidden');
  recordTarget.textContent = `${job.platformName} · ${job.title || job.projectTitle}（台账 ${job.recordId}）`;
  recordFeedback.textContent = '';
}

function renderJobs(jobs) {
  jobCount.textContent = String(jobs.length);
  jobsList.textContent = '';
  if (!jobs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '暂无待发任务。请在 OB 工作台点「浏览器助手填表」或让 Agent 预约 browser_draft。';
    jobsList.appendChild(empty);
    selectForRecord(null);
    return;
  }

  const recordable = jobs.find(j => j.recordId && j.status !== 'published');
  selectForRecord(recordable || null);

  for (const job of jobs) {
    const card = document.createElement('div');
    card.className = 'job';

    const head = document.createElement('div');
    head.className = 'job-head';
    const title = document.createElement('span');
    title.className = 'job-title';
    title.textContent = `${job.platformName} · ${job.title || job.projectTitle}`;
    const badge = document.createElement('span');
    badge.className = 'badge' + (job.status === 'ready_for_review' || job.status === 'published' ? ' ok' : job.status === 'error' ? ' warn' : '');
    badge.textContent = ({
      pending: '待填表',
      claimed: '已接管',
      uploading: '注入中',
      filled: '填表中',
      ready_for_review: '待用户发布',
      published: '已发布',
      error: '需人工协助'
    })[job.status] || job.status;
    head.append(title, badge);

    const meta = document.createElement('div');
    meta.className = 'muted small';
    meta.textContent = `${job.videoFilename} (${fmtSize(job.videoSize)})${job.hasCover ? ' · 含封面' : ''}`;

    const actions = document.createElement('div');
    actions.className = 'row';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'primary';
    openBtn.textContent = '打开后台并自动填表';
    openBtn.addEventListener('click', async () => {
      openBtn.disabled = true;
      openBtn.textContent = '启动中…';
      try {
        await send({ type: 'OB_START_JOB', serviceUrl: serviceInput.value.trim(), ticket: job.ticket, openTab: true });
        window.close();
      } catch (err) {
        openBtn.disabled = false;
        openBtn.textContent = '打开后台并自动填表';
        serviceMeta.textContent = err.message;
      }
    });

    const curBtn = document.createElement('button');
    curBtn.type = 'button';
    curBtn.textContent = '在当前页填写';
    curBtn.addEventListener('click', async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return;
      curBtn.disabled = true;
      try {
        await send({ type: 'OB_START_JOB', serviceUrl: serviceInput.value.trim(), ticket: job.ticket, openTab: false, targetTabId: tab.id });
        window.close();
      } catch (err) {
        curBtn.disabled = false;
        serviceMeta.textContent = err.message;
      }
    });

    actions.append(openBtn, curBtn);
    if (job.recordId) {
      const recBtn = document.createElement('button');
      recBtn.type = 'button';
      recBtn.textContent = '回填链接';
      recBtn.addEventListener('click', () => selectForRecord(job));
      actions.append(recBtn);
    }

    card.append(head, meta, actions);
    jobsList.appendChild(card);
  }
}

async function refresh() {
  connDot.className = 'dot';
  try {
    const res = await send({ type: 'OB_LIST_PENDING', serviceUrl: serviceInput.value.trim() });
    connDot.className = 'dot ok';
    serviceInput.value = res.serviceUrl;
    serviceMeta.textContent = `已连接本机 OpenBacklot v${res.version || ''}`;
    renderJobs(res.jobs || []);
  } catch (err) {
    connDot.className = 'dot err';
    serviceMeta.textContent = `未连上本机 OB：${err.message}`;
    jobsList.textContent = '';
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '请确认本机 OpenBacklot 服务正在运行（默认 http://127.0.0.1:4870）。';
    jobsList.appendChild(empty);
  }
}

refreshBtn.addEventListener('click', refresh);

recordBtn.addEventListener('click', async () => {
  if (!selectedRecordJob) return;
  const url = workUrlInput.value.trim();
  if (!/^https?:\/\//i.test(url)) {
    recordFeedback.textContent = '请粘贴以 https:// 开头的已发布作品链接';
    return;
  }
  recordBtn.disabled = true;
  try {
    await send({
      type: 'OB_RECORD_PUBLISHED',
      serviceUrl: serviceInput.value.trim(),
      ticket: selectedRecordJob.ticket,
      workUrl: url
    });
    recordFeedback.textContent = '已登记发布成功并更新 OB 台账！';
    workUrlInput.value = '';
    await refresh();
  } catch (err) {
    recordFeedback.textContent = err.message;
  } finally {
    recordBtn.disabled = false;
  }
});

(async () => {
  try {
    const res = await send({ type: 'OB_GET_SERVICE_URL' });
    if (res.serviceUrl) serviceInput.value = res.serviceUrl;
  } catch {}
  await refresh();
})();
