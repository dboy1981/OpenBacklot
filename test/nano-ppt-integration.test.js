// Integration tests for synced OB-Nano pptx module + manage_project(action="ppt") + openbacklot-ppt skill.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyNanoVendor } from '../distribution/sync-nano.mjs';
import { handleMcp } from '../apps/service/mcp.js';
import { createUseCases } from '../apps/service/usecases.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { parsePptxBuffer } from '../packages/media/nano-ppt.js';
import { probe } from '../packages/media/tools.js';
import { assetSlot, contentTarget, createProject, openProject, shotSlot } from '../packages/project/index.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64'
);

test('LOCK.json 锁定同步 packages/media/nano/pptx.js 且 SHA256 校验通过', () => {
  const res = verifyNanoVendor();
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.ok(res.count >= 4);
  const lock = JSON.parse(fs.readFileSync(path.resolve('packages/media/nano/LOCK.json'), 'utf8'));
  assert.ok(lock.files.some(f => f.src === 'src/pptx.js' && f.dest === 'packages/media/nano/pptx.js'));
});

test('MCP manage_project(action="ppt")：通用商业汇报导出 .pptx/.html/.mp4、inspect 解析与 openbacklot-ppt Skill', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ppt-home-'));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ppt-out-'));
  const ws = openWorkspace(home);
  const uc = createUseCases(ws);
  const caller = { kind: 'host', actor: 'agent:test', canApprove: false };
  t.after(() => {
    uc.close?.();
    ws.close?.();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
  });

  const rpc = async (method, params) => handleMcp({ jsonrpc: '2.0', id: 1, method, params }, { useCases: uc, caller });

  // 1. Skill resource exposed via MCP
  const skill = await rpc('resources/read', { uri: 'openbacklot://skills/ppt' });
  assert.match(skill.result.contents[0].text, /manage_project\(action="ppt"\)/);

  // 2. General business deck -> .pptx without projectId
  const deck = {
    title: 'Q4 商业复盘汇报',
    theme: 'business',
    aspect: '16:9',
    narrate: false,
    defaultDuration: 0.8,
    slides: [
      { layout: 'cover', title: 'Q4 商业复盘汇报', subtitle: '增长与交付双超预期', notes: '开场白' },
      { layout: 'bento', title: '四大核心支柱', bento: { hero: { tag: 'WIN', value: '¥1280万', title: '收入新高' }, items: [{ tag: 'RET', value: '68%', title: '次月留存' }, { tag: 'SPD', value: '-55%', title: '周期缩短' }] } },
      { layout: 'hero_stat', title: '交付效率翻倍', stat: { value: '2.2×', label: '提速倍数', delta: '+120%' }, bullets: [{ title: '自动化', text: '一键多端交付' }] },
      { layout: 'table', title: '里程碑', headers: ['阶段', '状态'], rows: [['M1', '完成'], ['M2', '进行中']], notes: '里程碑说明' }
    ]
  };
  const pptxPath = path.join(outDir, 'q4-review.pptx');
  const mcpPptx = await rpc('tools/call', {
    name: 'manage_project',
    arguments: { action: 'ppt', path: pptxPath, options: { deck } }
  });
  assert.notEqual(mcpPptx.result.isError, true, JSON.stringify(mcpPptx));
  const resPptx = mcpPptx.result.structuredContent;
  assert.equal(resPptx.format, 'pptx');
  assert.equal(resPptx.slideCount, 4);
  assert.ok(fs.existsSync(pptxPath));

  // 2b. Visual QA contact sheet .jpg (including non-corporate diary scrapbook theme)
  const sheetPath = path.join(outDir, 'q4-preview.jpg');
  const resSheet = await uc.manageProject({ action: 'ppt', mode: 'preview', path: sheetPath, options: { deck } }, caller);
  assert.equal(resSheet.format, 'contact_sheet');
  assert.equal(resSheet.slideCount, 4);
  assert.ok(fs.existsSync(sheetPath) && fs.statSync(sheetPath).size > 1000);

  const diaryPath = path.join(outDir, 'work-diary.pptx');
  const resDiary = await uc.manageProject({
    action: 'ppt',
    path: diaryPath,
    options: {
      deck: {
        title: '2026 工作手账',
        eyebrow: '2026 / WORK DIARY',
        theme: 'diary',
        slides: [
          { layout: 'cover', title: '2026 工作手账', subtitle: '非商务手账风' },
          { layout: 'two_col', title: '面向 2027', columns: [{ tag: '流程提效', title: '收敛卡点', bullets: ['统一模板'] }, { tag: '经验复用', title: '沉淀清单', bullets: ['复盘标杆'] }] }
        ]
      }
    }
  }, caller);
  assert.equal(resDiary.theme, 'diary');
  assert.equal(resDiary.slideCount, 2);
  assert.ok(fs.existsSync(diaryPath));

  // 3. Inspect existing .pptx via action="ppt", mode="inspect"
  const inspected = await uc.manageProject({ action: 'ppt', mode: 'inspect', path: pptxPath }, caller);
  assert.equal(inspected.mode, 'inspect');
  assert.equal(inspected.slideCount, 4);
  assert.equal(inspected.slides[0].notes, '开场白');
  assert.equal(inspected.slides[3].layout, 'table');

  // 4. Existing .pptx -> .html and .mp4
  const htmlPath = path.join(outDir, 'q4-review.html');
  const resHtml = await uc.manageProject({
    action: 'ppt',
    path: htmlPath,
    options: { deckPath: pptxPath }
  }, caller);
  assert.equal(resHtml.format, 'html');
  assert.equal(resHtml.slideCount, 4);
  assert.match(fs.readFileSync(htmlPath, 'utf8'), /Q4 商业复盘汇报/);

  const mp4Path = path.join(outDir, 'q4-review.mp4');
  const resMp4 = await uc.manageProject({
    action: 'ppt',
    path: mp4Path,
    options: { deck, resolution: '720p', fps: 12, narrate: false }
  }, caller);
  assert.equal(resMp4.format, 'mp4');
  assert.equal(resMp4.slideCount, 4);
  const info = await probe(mp4Path);
  assert.equal(info.video.width, 1280);
  assert.equal(info.video.height, 720);

  // 5. Refuse overwriting input .pptx
  await assert.rejects(
    () => uc.manageProject({ action: 'ppt', path: pptxPath, options: { deckPath: pptxPath } }, caller),
    /禁止覆写/
  );
});

test('OB 作品一键导出提案与分镜 PPT（自动汇总大纲、角色定妆照与分镜首帧）', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ppt-proj-home-'));
  const projDir = path.join(home, 'projects', 'neon-rain');
  const ws = openWorkspace(home);
  const uc = createUseCases(ws);
  const user = { kind: 'user', actor: 'user:test', canApprove: true };
  t.after(() => {
    uc.close?.();
    ws.close?.();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });

  fs.mkdirSync(path.dirname(projDir), { recursive: true });
  createProject(projDir, '霓虹雨夜');
  const p = openProject(projDir);
  try {
    const outRev = p.submit(contentTarget('outline'), Buffer.from(JSON.stringify({
      logline: '雨夜天台的真相追逐',
      hook: '一封来自明天的密信',
      characters: [{ name: '林雾', role: '女主', description: '黑风衣侦探' }],
      episodes: [{ no: 1, title: '雨夜启程', summary: '林雾在天台截获密信' }]
    }), 'utf8'), null, { actor: 'user:test', operationId: 'ppt-o1' });
    p.approve(outRev.id, { actor: 'user:test' });

    const assetsRev = p.submit(contentTarget('assets'), Buffer.from(JSON.stringify([
      { type: 'character', name: '林雾', role: '女主', appearance: '短发黑色风衣' }
    ]), 'utf8'), null, { actor: 'user:test', operationId: 'ppt-a1' });
    p.approve(assetsRev.id, { actor: 'user:test' });

    const boardRev = p.submit(contentTarget('storyboard', 1), Buffer.from(JSON.stringify({
      shots: [
        { id: 's01', seq: 1, duration: 3, scene: '雨夜天台', action: '林雾展开密信', line: '时间不多了。', speaker: '林雾' },
        { id: 's02', seq: 2, duration: 4, scene: '霓虹街口', action: '转身走入雨幕', line: '' }
      ]
    }), 'utf8'), null, { actor: 'user:test', operationId: 'ppt-b1' });
    p.approve(boardRev.id, { actor: 'user:test' });

    const portrait = p.media.addMedia(assetSlot('林雾', 'portrait'), TINY_PNG, { kind: 'image', ext: 'png', mime: 'image/png', source: 'upload', actor: 'user:test' });
    p.media.decide(portrait.id, 'accepted', { actor: 'user:test' });
    const ff = p.media.addMedia(shotSlot(1, 's01', 'first_frame'), TINY_PNG, { kind: 'image', ext: 'png', mime: 'image/png', source: 'upload', actor: 'user:test' });
    p.media.decide(ff.id, 'accepted', { actor: 'user:test' });
  } finally {
    p.close();
  }

  const opened = await uc.manageProject({ action: 'open', path: projDir }, user);
  const res = await uc.manageProject({
    action: 'ppt',
    projectId: opened.projectId,
    episode: 1,
    mode: 'pptx'
  }, user);
  assert.equal(res.format, 'pptx');
  assert.equal(res.theme, 'cinema');
  assert.ok(res.slideCount >= 4, `应包含封面+大纲+角色卡+分镜页，实际 ${res.slideCount}`);
  assert.ok(fs.existsSync(res.path));

  const parsed = parsePptxBuffer(fs.readFileSync(res.path));
  assert.equal(parsed.title, '霓虹雨夜');
  assert.equal(parsed.slides.length, res.slideCount);
});
