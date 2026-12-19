import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { BLOCKOUT_MATERIAL_SLOTS } from '../packages/production/stage-blockout.js';
import { listGuides, createGuideController } from '../apps/workbench/guide-mode.js';

test('buildStageBlockout compiles 6 semantic material slots and renders zero-GPU multi-angle SVGs', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p2-1-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const useCases = createUseCases(openWorkspace(path.join(root, 'home')));
  const user = { kind: 'user', actor: 'user:web', canApprove: true };
  const proj = useCases.createProject({ path: path.join(root, 'p3d'), title: '白模测试' }, user);

  assert.equal(Object.keys(BLOCKOUT_MATERIAL_SLOTS).length, 6);

  const out = useCases.buildStageBlockout({
    projectId: proj.projectId,
    name: 'rainy-station',
    unit: 'm',
    views: ['front', 'left', 'top', 'iso'],
    primitives: [
      { id: 'floor', label: '站台青石板', kind: 'box', slot: 'secondary', at: [0, 0, 0.1], size: [8, 4, 0.2] },
      { id: 'tram', label: '电车车厢', kind: 'box', slot: 'primary', at: [-2.2, 0, 1.6], size: [2.4, 3.6, 2.8] },
      { id: 'win', label: '车厢侧窗', kind: 'opening', slot: 'glass', at: [-0.95, 0, 1.8], size: [0.1, 2.6, 1.0] },
      { id: 'lamp', label: '霓虹站牌', kind: 'prop', slot: 'emissive', at: [2.5, 1.2, 2.6], size: [0.6, 0.2, 0.4] }
    ]
  });

  assert.equal(out.primitiveCount, 4);
  assert.equal(out.stageProps.length, 4);
  assert.equal(fs.existsSync(out.specPath), true);
  for (const view of ['front', 'left', 'top', 'iso']) {
    const svgFile = out.views[view];
    assert.equal(fs.existsSync(svgFile), true);
    const svg = fs.readFileSync(svgFile, 'utf8');
    assert.match(svg, /^<svg xmlns=/);
    assert.match(svg, /<polygon /);
  }
});

test('guide-mode provides read-only guides and safe headless state transitions', () => {
  const guides = listGuides();
  assert.ok(guides.length >= 3);
  const ctrl = createGuideController();
  assert.equal(ctrl.state().active, false);
  const started = ctrl.start('host-setup');
  assert.equal(started.active, true);
  assert.equal(ctrl.state().guideId, 'host-setup');
  ctrl.stop();
  assert.equal(ctrl.state().active, false);
});
