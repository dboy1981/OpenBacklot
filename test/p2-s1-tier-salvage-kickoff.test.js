// P2 引导闭环 + S1 成本分级与零费用优先自愈回归测试：
// 1. 镜头成本分级编译器（Tier 0-3 + 防 PPT 护栏 + 分镜体检与出片准备透传）
// 2. 零费用优先自愈调度器（裁尾/裁头/拼镜/拉色/L-Cut 遮口型/防死循环 + record_review 实测）
// 3. 工作区自定义创意蓝图模板（保存/复用/删除）
// 4. 系列/续集开局一键继承（资产+定妆照+导演总纲+蓝图）与 Visual Lock 分级预算白盒 + Animatic 按钮
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { compileShotTiers } from '../packages/production/shot-tier-compiler.js';
import { evaluateAutoSalvage } from '../packages/production/auto-salvage.js';
import { writingGuide } from '../packages/production/guides.js';
import { locate } from '../packages/media/tools.js';

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function setup(t, name) {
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
  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true },
    catalog: {
      image: [{ id: 'img-1', providerId: 'p1', name: 'Img 1', location: 'cloud' }],
      video: [{ id: 'vid-seedance-2', providerId: 'p1', name: 'Seedance 2.5', location: 'cloud' }]
    }
  });
  await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: 'img-1', providerId: 'p1' } });
  await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: 'vid-seedance-2', providerId: 'p1' } });
  return { dir, svc, agent, web };
}

test('镜头成本分级编译器：准确划分 Tier 0–3 并强制执行防 PPT 连续静图护栏', () => {
  const shots = [
    { id: 's001', seq: 1, duration: 2.5, dramatic_role: 'hook', characters: ['林夏'], action: '林夏推开门发现桌上血书', line: '谁在这里？', framing: '近景' },
    { id: 's002', seq: 2, duration: 3.0, characters: [], action: '深夜暴雨中的旧公寓外景建立空镜', framing: '远景' },
    { id: 's003', seq: 3, duration: 2.0, characters: [], action: '门后泛黄守则纸条道具特写', framing: '特写' },
    // 第 3 个连续静图候选必须触发防 PPT 护栏回升为 standard_i2v
    { id: 's004', seq: 4, duration: 2.5, characters: [], action: '窗外雨滴打在玻璃上的静物空镜', framing: '特写' },
    { id: 's005', seq: 5, duration: 4.0, characters: ['林夏', '陈默'], action: '两人坐在桌边低声对峙', line: '你昨晚去过三楼。', framing: '中景' },
    { id: 's006', seq: 6, duration: 3.0, dramatic_role: 'climax', characters: ['林夏', '反派'], action: '反派飞身劈砍，林夏格挡火星四溅', framing: '中近景' },
    { id: 's007', seq: 7, duration: 2.5, characters: ['林夏'], action: '林夏收好车票', framing: '中景' }
  ];
  const rep = compileShotTiers(shots, { acceptedShotIds: ['s007'] });
  assert.equal(rep.totalShots, 7);
  assert.equal(rep.shots[0].tierId, 'hero_premium', '首镜黄金钩子必须锁定 Hero');
  assert.equal(rep.shots[1].tierId, 'static_25d', '无人空镜编入 Tier 1 静图 2.5D');
  assert.equal(rep.shots[2].tierId, 'static_25d', '道具文字特写编入 Tier 1 静图 2.5D');
  assert.equal(rep.shots[3].tierId, 'standard_i2v', '连续第 3 镜触发防 PPT 护栏回升为常规视频');
  assert.equal(rep.shots[3].guardedAgainstStaticStreak, true);
  assert.equal(rep.shots[4].tierId, 'standard_i2v', '双人对白为常规视频');
  assert.equal(rep.shots[5].tierId, 'hero_premium', '高潮打斗锁定 Hero');
  assert.equal(rep.shots[6].tierId, 'reuse', '已采纳成片编入 Tier 0 复用');
  assert.equal(rep.estimatedVideoCalls.saved, 3);
  assert.ok(rep.estimatedVideoCalls.savingsPercent >= 40);
  assert.match(rep.summaryLine, /Hero 顶配 2 镜/);
  assert.match(rep.summaryLine, /静图 2\.5D 省钱镜 2 镜/);
});

test('零费用优先自愈调度器：尾段裁切、跨版拼镜、拉色、L-Cut 遮口型与防死循环上限', () => {
  const baseMedia = { id: 'm-cur', kind: 'video', duration: 4.5, source: 'generated' };

  // 1. 尾段崩坏 → 裁尾 + 微推
  const tail = evaluateAutoSalvage({
    projectId: 'p1', media: baseMedia,
    checks: { anatomy: { conclusion: 'fail', evidence: '最后 0.7 秒角色右手明显畸变融化' } },
    slotVersions: [baseMedia]
  });
  assert.equal(tail.eligible, true);
  assert.equal(tail.strategy, 'tail_cut_zoom');
  assert.equal(tail.salvageCall.tool, 'attach_media');
  assert.equal(tail.salvageCall.args.localRepair.tailCut, 0.7);

  // 2. 两版前半/后半互补 → 跨版拼镜
  const older = { id: 'm-old', kind: 'video', duration: 4.5, source: 'generated', review: { note: '前半段起幅抖动，后半段稳定可用' } };
  const splice = evaluateAutoSalvage({
    projectId: 'p1', media: baseMedia,
    note: '前半段表演极好，后半段画面崩坏穿帮',
    slotVersions: [older, baseMedia]
  });
  assert.equal(splice.eligible, true);
  assert.equal(splice.strategy, 'splice_takes');
  assert.equal(splice.salvageCall.args.repairFromMediaId, 'm-cur');
  assert.equal(splice.salvageCall.args.localRepair.spliceTakes.endingMediaId, 'm-old');

  // 3. 色温偏灰 → 本地色彩锚定
  const color = evaluateAutoSalvage({
    projectId: 'p1', media: baseMedia,
    checks: { color: { conclusion: 'fail', evidence: '整体画面太暗且与上镜色温断层' } },
    slotVersions: [baseMedia]
  });
  assert.equal(color.eligible, true);
  assert.equal(color.strategy, 'color_anchor');
  assert.equal(color.salvageCall.args.localRepair.colorAnchor, 'prev_shot');

  // 4. 轻微口型瑕疵 + 同场有反应空镜 → L-Cut 覆画建议
  const lip = evaluateAutoSalvage({
    projectId: 'p1', media: baseMedia, episode: 1,
    shot: { seq: 2, scene: '旧书店', line: '你终于来了' },
    boardShots: [
      { seq: 2, scene: '旧书店', line: '你终于来了' },
      { seq: 3, scene: '旧书店', line: '', action: '听者眼神微震反应特写' }
    ],
    checks: { lipsync: { conclusion: 'fail', evidence: '口型后半句轻微对不上，但表演情绪极佳' } },
    slotVersions: [baseMedia]
  });
  assert.equal(lip.eligible, true);
  assert.equal(lip.strategy, 'l_cut_cutaway');
  assert.equal(lip.cutAdvice.coverWithSeq, 3);

  // 5. 全局换脸硬伤 → 拒绝自愈，要求重拍
  const severe = evaluateAutoSalvage({
    projectId: 'p1', media: baseMedia,
    checks: { identity: { conclusion: 'fail', evidence: '主角严重换脸，完全不是同一个人' } },
    slotVersions: [baseMedia]
  });
  assert.equal(severe.eligible, false);
  assert.equal(severe.strategy, 'regen_required');

  // 6. 已执行过 1 次 local-repair → 命中上限防止死循环
  const exhausted = evaluateAutoSalvage({
    projectId: 'p1', media: baseMedia,
    checks: { anatomy: { conclusion: 'fail', evidence: '尾段 0.5 秒仍有瑕疵' } },
    slotVersions: [{ id: 'm-repaired', kind: 'video', source: 'local-repair' }, baseMedia]
  });
  assert.equal(exhausted.eligible, false);
  assert.equal(exhausted.strategy, 'exhausted');
});

