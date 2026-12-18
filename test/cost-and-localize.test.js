import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { estimateEpisodeCost } from '../packages/production/cost-ledger.js';

function tempEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p1-2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const useCases = createUseCases(openWorkspace(path.join(root, 'home')));
  const user = { kind: 'user', actor: 'user:web', canApprove: true };
  return { root, useCases, user };
}

test('estimateEpisodeCost computes 3 tiers and credits local 2.5D/code shot savings', () => {
  const est = estimateEpisodeCost({
    assetCount: 3,
    shots: [
      { seq: 1, duration: 4, code_template: 'still', line: '' },
      { seq: 2, duration: 5, framing: '近景', action: '人物正面开口对白', line: '沉睡三百年，该醒了。' },
      { seq: 3, duration: 4, framing: '全景', action: '两人激烈搏斗劈砍格挡', line: '' }
    ]
  });
  assert.equal(est.localZeroCostSec, 4);
  assert.equal(est.paidVideoSec, 9);
  assert.ok(est.tiers.economy.totalUsd < est.tiers.balanced.totalUsd);
  assert.ok(est.tiers.balanced.totalUsd < est.tiers.flagship.totalUsd);
  assert.ok(est.localSavingsUsd.vsFlagship > 0);
});

test('projectCostSummary + multi-language localization pipeline protect master files and flag overflow/lip-sync shots', t => {
  const { root, useCases, user } = tempEnv(t);
  const proj = useCases.remixProject({
    templateId: 'reverse-hook-916',
    title: '出海本地化测试',
    path: path.join(root, 'loc-proj')
  }, user);

  const cost = useCases.projectCostSummary({ projectId: proj.projectId, episode: 1 });
  assert.equal(cost.currency, 'USD');
  assert.equal(cost.episodes.length, 1);
  assert.equal(cost.spentEstimateUsd, 0);

  const sheet = useCases.exportLocalizationSheet({ projectId: proj.projectId, episode: 1, targetLangs: ['en', 'ja'] });
  assert.equal(sheet.cueCount, 1);
  assert.equal(sheet.cues[0].seq, 2);
  assert.equal(sheet.cues[0].lipSyncRecommended, true);

  const applied = useCases.applyLocalizationPack({
    projectId: proj.projectId,
    episode: 1,
    lang: 'en',
    translations: [
      { seq: 2, text: 'Playing a private voice note aloud? I guess this meeting is already over, right?' }
    ]
  });
  assert.equal(fs.existsSync(applied.srtPath), true);
  assert.equal(fs.existsSync(applied.manifestPath), true);
  assert.deepEqual(applied.lipSyncShots, [2]);
  assert.equal(applied.overflowShots.length, 1);
  assert.match(fs.readFileSync(applied.srtPath, 'utf8'), /00:00:03,000 --> 00:00:07,000/);

  // Reject path traversal in lang
  assert.throws(() => useCases.applyLocalizationPack({
    projectId: proj.projectId,
    episode: 1,
    lang: '../../evil',
    translations: [{ seq: 2, text: 'hi' }]
  }), /标准语言码/);
});
