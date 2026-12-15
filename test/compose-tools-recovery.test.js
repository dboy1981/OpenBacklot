import test from 'node:test';
import assert from 'node:assert/strict';
import { receiptGuidance } from '../apps/service/tool-guidance.js';

const failed = { state: 'failed', error: { code: 'TOOL_MISSING', step: 'check_tools' } };
const guide = (action, result) => receiptGuidance('compose_episode', { action, episode: 1, projectId: 'p' }, result);

test('合成缺少 FFmpeg 时，直接回执和异步查询都先扫描，不直接安装或重复合成', () => {
  for (const action of [undefined, 'compose', 'delivery', 'status']) {
    const next = guide(action, ['delivery', 'status'].includes(action) ? { renders: [failed] } : { render: failed });
    assert.equal(next.owner, 'agent');
    assert.equal(next.tool, 'manage_project');
    assert.deepEqual(next.args, { action: 'repair_tools', repairAction: 'rescan' });
    const prompt = receiptGuidance(next.tool, next.args, { ok: false, ffmpegReady: false });
    assert.equal(prompt.owner, 'user');
    assert.match(prompt.button.send, /同意.*FFmpeg.*ffprobe/);
    assert.equal(receiptGuidance(next.tool, next.args, { ffmpegReady: true }).owner, 'done');
  }
});

test('已过期的失败、仍在合成、空间不足和配音工具错误不进入 FFmpeg 配置', () => {
  for (const renders of [[{ ...failed, upToDate: false }], [failed, { state: 'running' }],
    [{ state: 'failed', error: { code: 'DISK_FULL', step: 'check_space' } }],
    [{ state: 'failed', error: { code: 'TOOL_MISSING', step: 'voice' } }]]) {
    assert.notEqual(guide('status', { renders }).args?.action, 'repair_tools');
  }
});
