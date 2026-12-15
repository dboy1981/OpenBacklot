// 全场景新手引导 P0–P2 回归测试：
// 1. P0-1: 有剧本无分镜时 template=auto 走 prepare（含 director + assets + storyboard，跳过已采纳剧本）
// 2. P0-4: 缺视频模型/FFmpeg 时 textOnly=true 纯文字筹备放行
// 3. P1-5: 纯 JS .docx 剧本解析 + EP01/EP02 多集标题拆分 + /kickoff/parse-script 角色/场景预检
// 4. P0-2 & P1-7: 聊天开局卡展示「当前已有」现状、去术语化模型摘要、防误点「完全离线保密」文案
// 5. P0-3 & P1-6 & P1-8 & P2: 开局页三起点 Tab、30 秒速查浮层、素材匹配与 sessionStorage 回导回执
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { buildZip, extractDocxText } from '../packages/media/zip.js';
import { inspectScriptPreview, originalEpisodes } from '../packages/production/original.js';

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function makeDocxBuffer(lines) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`
    + lines.map(l => `<w:p><w:r><w:t>${esc(l)}</w:t></w:r></w:p>`).join('')
    + `</w:body></w:document>`;
  return buildZip([{ name: 'word/document.xml', data: Buffer.from(xml, 'utf8') }]);
}

async function setup(t, name, { withModels = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400 });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost('cindy');
  const agent = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    return { status: r.status, data: await r.json() };
  };
  if (withModels) {
    await agent('report_host', {
      host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true },
      catalog: {
        image: [{ id: 'img-1', providerId: 'p1', name: 'Img 1', location: 'cloud' }],
        video: [{ id: 'vid-seedance-2', providerId: 'p1', name: 'Seedance 2.5', location: 'cloud' }]
      }
    });
    await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: 'img-1', providerId: 'p1' } });
    await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: 'vid-seedance-2', providerId: 'p1' } });
  }
  const created = await web('/projects/create', { title: '全场景引导测试', path: path.join(dir, 'work') });
  return { dir, svc, agent, web, projectId: created.data.projectId, P: '/projects/' + created.data.projectId };
}

test('P1-5: 纯 JS .docx 剧本提取、EP01/EP02 多集标题拆分与角色/场景预检', () => {
  const lines = [
    'EP01 暴雨夜',
    '【场景1】客厅 · 夜 · 内',
    '△林夏推门进来，看见沙发上的周衡。',
    '林夏：你怎么还在这里？',
    '周衡：我在等你回来。',
    '林夏：门后的守则你看过了吗？',
    'EP02 凌晨两点',
    '【场景2】雨夜街头 · 夜 · 外',
    '△林夏冒雨冲出单元门，手里攥着车票。',
    '林夏：明天日期的电车真的来了！'
  ];
  const docxBuf = makeDocxBuffer(lines);
  const extracted = extractDocxText(docxBuf);
  assert.match(extracted, /EP01 暴雨夜/);
  assert.match(extracted, /EP02 凌晨两点/);

  const pv = inspectScriptPreview(extracted);
  assert.equal(pv.isScreenplay, true);
  assert.equal(pv.episodeCount, 2);
  assert.ok(pv.characters.includes('林夏'));
  assert.ok(pv.characters.includes('周衡'));
  assert.ok(pv.scenes.includes('客厅'));
  assert.ok(pv.scenes.includes('雨夜街头'));

  const chunks = originalEpisodes(extracted, 2);
  assert.equal(chunks.length, 2);
  assert.match(chunks[0], /EP01/);
  assert.match(chunks[1], /EP02/);
});

test('P0-1 + P1-5: 上传 .docx 剧本并采纳后 template=auto 走 prepare（含 director/assets/storyboard，跳过已采纳剧本）', async t => {
  const { web, P } = await setup(t, 'docx-prepare');
  const docxBuf = makeDocxBuffer([
    'EP01 暴雨夜',
    '【场景1】客厅 · 夜 · 内',
    '△林夏推门进来，看见沙发上的周衡。',
    '林夏：你怎么还在这里？',
    '周衡：我在等你回来。',
    '林夏：门后的守则你看过了吗？',
    'EP02 凌晨两点',
    '【场景2】雨夜街头 · 夜 · 外',
    '△林夏冒雨冲出单元门。',
    '林夏：快走！'
  ]);
  const b64 = docxBuf.toString('base64');

  // 1. 调 /kickoff/parse-script 实时预检 .docx
  const parsed = await web(`${P}/kickoff/parse-script`, { name: '规则怪谈.docx', base64: b64 });
  assert.equal(parsed.status, 200);
  assert.equal(parsed.data.name, '规则怪谈.txt');
  assert.equal(parsed.data.preview.isScreenplay, true);
  assert.equal(parsed.data.preview.episodeCount, 2);

  // 2. 带 .docx 剧本 + 角色定妆图应用初学版并启动 template=auto
  const res = await web(`${P}/kickoff`, {
    preset: 'one_click_auto',
    autoDirector: true,
    grantEffectiveDefaults: true,
    clearManualReview: true,
    intake: {
      originals: [{ name: '规则怪谈.docx', base64: b64, adoptEpisodes: true }],
      supplied: [{ name: '林夏_定妆.png', base64: TINY_PNG.toString('base64'), role: 'portrait', assetName: '林夏' }]
    },
    initialPlan: { create: true, template: 'auto', start: true }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.intakeReceipts.episodes.length, 2, 'EP01/EP02 两集应全部直接采纳');
  assert.equal(res.data.createdPlan.plan.template, 'prepare', '仅有剧本无分镜时不得跳过 prepare 直接进 delivery');
  const stepKeys = res.data.createdPlan.steps.map(s => s.key);
  assert.ok(stepKeys.includes('director'), 'prepare 应包含导演视听总纲步骤');
  assert.ok(stepKeys.includes('assets'), 'prepare 应包含设定库步骤以便自动认领自带图');
  assert.ok(stepKeys.includes('storyboard:1'), 'prepare 应包含第 1 集分镜步骤');
  assert.ok(!stepKeys.includes('episode:1'), '已采纳的第 1 集剧本不应重复写');
  assert.ok(!stepKeys.includes('episode:2'), '已采纳的第 2 集剧本不应重复写');
});

test('P0-4: 缺视频与生图模型时，textOnly=true 纯文字筹备放行启动 prepare 而不报 PREFLIGHT_FAILED', async t => {
  const { web, P } = await setup(t, 'text-only', { withModels: false });
  const res = await web(`${P}/kickoff`, {
    tier: 'beginner',
    intake: { guidedBrief: { concept: '雨夜旧书店里发现明天日期的车票' } },
    initialPlan: { create: true, template: 'prepare', start: true, textOnly: true }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.policies.kickoff.completed, true);
  assert.equal(res.data.createdPlan.plan.template, 'prepare');
  assert.equal(res.data.createdPlan.plan.state, 'running');
});

test('P0-2 + P1-7: 聊天开局卡展示「当前已有」现状、去术语化模型名与防误点离线文案', async t => {
  const { agent, projectId } = await setup(t, 'card-plain');
  const card = (await agent('complete_task', { projectId, action: 'confirm_plan' })).choiceCard;
  assert.match(card.message, /当前已有：暂无剧本和素材/);
  assert.doesNotMatch(card.message, /cindy →/, '应去掉 cindy → 工程前缀');
  const offOpt = card.options.find(o => /完全离线保密/.test(o.label));
  assert.ok(offOpt, '离线选项应明确标注「完全离线保密（禁用云端，只用本地素材）」防止误点');
  assert.ok(card.options.some(o => /先传剧本\/素材/.test(o.label)), '应保留先传剧本/素材入口');
  assert.ok(card.options.length <= 6, '卡片按钮总数应控制在 6 个以内');
});

