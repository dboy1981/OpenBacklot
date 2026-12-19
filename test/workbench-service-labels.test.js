import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function useEnglish(t) {
  const catalog = fs.readFileSync(new URL('../apps/workbench/locales/en.json', import.meta.url), 'utf8');
  const globals = { document: { documentElement: {} }, location: { protocol: 'http:', search: '?lang=en' },
    fetch: async url => { assert.equal(url, '/locales/en.json'); return new Response(catalog); } };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; });
  }
}

test('英文作品卡片翻译旧版审片、采纳及生成状态，保留自定义备注和素材名', async t => {
  useEnglish(t);
  const { checkpointText } = await import('../apps/workbench/project-gallery.js');
  const display = (checkpointSummary, checkpointSource) => checkpointText({ checkpointSummary, checkpointSource });
  assert.equal(display('素材审片：pass'), 'Media review: Pass');
  assert.equal(display('第 1 集 · 第 3 镜审片：fail'), 'Episode 1 · Shot 3 · Review: Fail');
  assert.equal(display('已采纳 素材（abc-123）'), 'Media · Approved (abc-123)');
  assert.equal(display('第 2 集 · 第 4 镜 video已准备生成'), 'Episode 2 · Shot 4 · Video · Ready to generate');
  assert.equal(display('设定「小雪」已准备生成'), 'Reference “小雪” · Ready to generate');
  assert.equal(display('素材审片：pass', 'manage_project:set_checkpoint'), '素材审片：pass');
  assert.equal(display('备注：素材审片：pass'), '备注：素材审片：pass');
  assert.equal(display('素材审片：pass，等片尾修改'), '素材审片：pass，等片尾修改');
  assert.equal(display('第 4 集 · 合成running'), 'Episode 4 · Rendering');
});

test('英文界面翻译实际工具路线、主机连接状态和资源分类，保留模型名称和标识', async t => {
  useEnglish(t);
  const { routeChain, routeProblem, libraryCategories, connectionStatus } = await import('../apps/workbench/service-labels.js');
  const { msg } = await import('../apps/workbench/i18n.js');
  const { capabilities, resolve } = await import('../apps/service/routing.js');
  const { describeHost } = await import('../apps/service/task-service.js');
  const { LIBRARY_CATEGORIES } = await import('../packages/project/library.js');
  const { routeOptions } = await import('../apps/workbench/settings-view.js');
  const context = { project: {}, workspace: {}, hosts: [], catalogs: {}, fallback: null };
  const resolved = (capability, override) => resolve({ ...context, capability, override });
  const en = value => {
    assert.ok(value);
    assert.doesNotMatch(value, /[\u3400-\u9fff]|undefined|\{\d+\}/);
  };
  for (const [id, cap] of Object.entries(capabilities)) {
    en(msg(cap.label));
    en(routeProblem(resolved(id, null)) || routeChain(resolved(id, null)));
  }
  for (const key of ['discovery', 'report', 'delivery', 'none']) {
    en(connectionStatus(describeHost({ verified: { [key]: true } })));
  }
  const categories = libraryCategories(LIBRARY_CATEGORIES);
  assert.deepEqual(Object.keys(categories), Object.keys(LIBRARY_CATEGORIES));
  Object.values(categories).forEach(en);
  for (const route of [
    { method: 'agent-auto' }, { method: 'agent-auto', tierPolicy: 'cost_first' },
    { method: 'host-evidence' }, { method: 'manual' }
  ]) en(routeChain(resolved('review', route)));
  for (const nativeAudio of [true, false, undefined]) {
    en(routeChain(resolved('video', { method: 'agent-mcp', server: 'mivo-tool', nativeAudio })));
  }
  assert.equal(routeChain({chain:'Cindy → 云端生成 → 本机执行'}), 'Cindy → 云端生成 → Run locally');
  assert.equal(routeChain({chain:'原始自定义记录'}), '原始自定义记录');
  const voice = [{engine:'kokoro',label:'本机 Kokoro 神经语音（免费不外发）'},
    {engine:'macos-say',label:'本机 macOS 系统语音（免费不外发）'},
    {engine:'windows-sapi',label:'本机 Windows 系统语音（免费不外发）'},
    {engine:'edge-tts',label:'本机 edge-tts 语音引擎（免费）'}];
  const options = routeOptions('voice', { catalogs:{}, fallback:{}, localEngines:{ voice } });
  for (const {engine} of voice) {
    const {label,value} = options.find(o => o.key === 'local:' + engine);
    en(label);
    assert.deepEqual(value, {method:'local-engine',engine});
    const result = resolved('voice', value);
    en(result.ok ? routeChain(result) : routeProblem(result));
  }
  assert.equal(routeChain({ chain: '本机 → Kokoro 本机神经语音（3） → 不外发' }), 'Local → Local Kokoro neural voice (3) → No external sharing');
  assert.equal(routeChain({ chain: '本机 → macOS 系统语音（小明） → 不外发' }), 'Local → macOS system voice (小明) → No external sharing');
});

test('本机媒体工具翻译 FFmpeg 检测、安装及错误文案，保留目录、命令与诊断', async t => {
  useEnglish(t);
  const { toolRepairMessage } = await import('../apps/workbench/settings-view.js');
  for (const text of [
    'FFmpeg 与 ffprobe 已通过运行校验。', '未找到完整的 FFmpeg 与 ffprobe。', '便携版自动下载',
    '已验证并保存 ffmpeg 路径', '下载 FFmpeg 便携包失败：网络不可达',
    'ffmpeg 校验失败：版本信息不匹配；ffprobe 校验失败：ENOENT',
    '当前 Windows 环境未检测到可直接调用的包管理器，请手动执行「winget install FFmpeg」安装或填写 FFmpeg 路径'
  ]) assert.doesNotMatch(toolRepairMessage(text), /[\u3400-\u9fff]|undefined|\{\d+\}/);
  assert.equal(toolRepairMessage('例如 C:\\视频\\ffmpeg.exe'), 'e.g. C:\\视频\\ffmpeg.exe');
  assert.equal(toolRepairMessage('找不到文件：/媒体/ffmpeg'), 'File not found: /媒体/ffmpeg');
  assert.match(toolRepairMessage('Linux 安装需要管理员权限，请在终端执行「sudo apt install ffmpeg」或改用便携版自动安装'), /sudo apt install ffmpeg/);
  assert.equal(toolRepairMessage('ffprobe 校验失败：错误 $& {0}'), 'ffprobe verification failed: 错误 $& {0}');
});

test('本机工具英文卡片覆盖硬件、检测、安装同意、下载进度和重试，不翻译模型名', async t => {
  useEnglish(t);
  const { engineMessage, engineCard } = await import('../apps/workbench/engine-setup.js');
  const { inspectEngine } = await import('../apps/service/local-engines.js');
  const { msg } = await import('../apps/workbench/i18n.js');
  document.createElement = tag => ({
    tag, children: [], append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(k, v) { this[k] = v; }, addEventListener() {}
  });
  function text(node) {
    return typeof node === 'string' ? node : [node.textContent, ...node.children.map(text)].filter(Boolean).join(' ');
  }
  const mac = { platform: 'darwin', arch: 'arm64', release: '24.0' };
  const engine = tool => ({ ...inspectEngine(tool, mac), present: true, ffmpegReady: true,
    state: 'detected', message: '已检测到本机环境。' });
  const whisper = { ...engine('whisper'), locked: false, active: 'small', selected: 'small',
    model: 'ggml-small.bin', engine: 'whisper-cli',
    choices: [{ id: 'small', label: 'ggml-small.bin · 区分说话人', installed: true, engine: 'whisper-cli' }] };
  const result = text(engineCard({ whisper, avatar: engine('avatar'), blender: true }));
  assert.doesNotMatch(result, /[\u3400-\u9fff]|undefined/);
  for (const part of ['Whisper offline speech recognition', 'Local environment detected', 'Apple silicon', 'Metal', 'ggml-small.bin', 'Speaker identification', 'Avatar presenter']) assert.ok(result.includes(part), part);
  for (const options of [mac, { platform: 'win32', arch: 'x64' }, { platform: 'linux', arch: 'x64' }]) {
    for (const tool of ['whisper', 'avatar']) {
      const info = inspectEngine(tool, options);
      assert.doesNotMatch([msg(info.label), msg(info.consent), engineMessage(info.message), msg(info.machine?.device || '')].join(' '), /[\u3400-\u9fff]/);
    }
  }
  assert.match(msg(engine('avatar').consent), /Commercial use is prohibited/);
  assert.equal(engineMessage('验证 我的模型 模型'), 'Verifying the 我的模型 model');
  for (const status of ['已检测到本机环境。 处理音视频还需要 FFmpeg 与 ffprobe。', '引擎与模型已通过加载测试。 还需配置 FFmpeg 与 ffprobe。',
    '下载数字人模型 1/3 · 45 MB', '下载独立 Python · 47 MB', '加载并验证 small', '模型已验证并切换，后续识别将使用新配置。',
    '下载 small · 23 / 465 MiB未完成。文件校验失败，可重试。 已保留原来的设置。']) {
    assert.doesNotMatch(engineMessage(status), /[\u3400-\u9fff]|undefined/);
  }
});

test('英文制作计划展开详情使用可读提示，保留原始执行参数、用户计划名和真实错误', async t => {
  useEnglish(t);
  document.createElement = () => ({
    children: [], append(...nodes) { this.children.push(...nodes); },
    addEventListener() {}, setAttribute(key, value) { this[key] = value; }
  });
  const { S } = await import('../apps/workbench/dom.js');
  const { planCard } = await import('../apps/workbench/plan-view.js');
  const { planTitle, planStatus, planMessage } = await import('../apps/workbench/production-labels.js');
  const before = S.project;
  t.after(() => { S.project = before; });
  S.project = { projectId: 'p' };
  const instruction = '调用 compose_episode，带 planId、episode、mode=final，等待完成或用 get_delivery 查询原渲染。';
  const plan = {
    plan: { id: 'p1', state: 'running', spec: { autoAdvance: true }, title: '第 3 集漫剧制作', template: 'delivery' },
    used: { initial: 8, maxInitial: 11, retakes: 1, maxRetakes: 6 },
    runner: { enabled: false, chat: { message: '在当前对话里连续制作' } },
    status: { kind: 'waiting_claim', message: instruction }, next: { action: 'compose', instruction },
    steps: Array.from({ length: 11 }, (_, i) => ({ label: '第 ' + (i + 1) + ' 镜', state: 'done',
      orders: 1, budget: { used: 1, limit: 1, granted: 0 } }))
  };
  const snapshot = structuredClone(plan);
  const read = el => typeof el === 'string' ? el : [el.textContent, el['aria-label'], ...el.children.map(read)].filter(Boolean).join(' ');
  const rendered = read(planCard(plan));
  assert.deepEqual(plan, snapshot);
  assert.doesNotMatch(rendered, /[\u3400-\u9fff]|undefined|\{\d+\}|compose_episode/);
  for (const text of ['Episode 3 · Motion comic', 'Production continues in this chat', 'Final cut', 'Shot 11']) assert.ok(rendered.includes(text), text);
  for (const text of ['第 2 集托管出片', '第 2 集导演托管', '第 2 集第 3–8 镜逐镜出片', '重写第 2 集剧本与分镜']) assert.doesNotMatch(planTitle(text), /[\u3400-\u9fff]/);
  for (const text of ['第 3 集漫剧制作（我的剪辑）', '保存', '小林的计划']) assert.equal(planTitle(text), text);
  for (const text of ['第 2 镜待审片（cindy 在线）', '第 2 镜等待上一镜的尾帧', '第 2 镜已自主出片 3 次，需要你为这一镜追加授权',
    '第 2 镜要重拍，但重拍额度已用完（3/3）', '第 2 镜有一次出片结果未知（任务 未登记编号），计划停在这里', '整集制作已暂停', '第 2 镜生成中', '自动重试中（第 1/3 次）', '第 2 镜有 3 版待你审核', '第 2 镜等待出片，没有在线的宿主 Agent，计划已保存',
    '第 2 集剧本、分集大纲 已交稿，等你审核', '第 2 集分镜 已就绪，等待派发或领取', '文字素材已齐并自动启动「第 2 集托管出片」', instruction]) {
    assert.doesNotMatch(planMessage(text), /[\u3400-\u9fff]/, text);
  }
  assert.equal(planStatus({ ...plan, status: { kind: 'blocked', message: 'Error reading 雨夜.mp4' } }), 'Error reading 雨夜.mp4');
  assert.match(planStatus({ ...plan, next: { ...plan.next, failedShot: 7 } }), /shot 7/);
  assert.match(planStatus({ ...plan, next: { action: 'review', manualMode: true, instruction } }), /approval/);
});
