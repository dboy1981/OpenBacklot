import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { findChrome, preflightWebMotion, WEB_MOTION_TEMPLATES } from '../packages/media/web-motion.js';

test('built-in motion samples stay readable across portrait, landscape and square without timeline media', {
  skip: !findChrome() && '需要 Chrome 或 Chromium'
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-template-check-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const output = path.join(dir, 'preview.png');
  for (const template of WEB_MOTION_TEMPLATES.filter(name => name !== 'custom_html')) {
    for (const aspectRatio of ['portrait', 'landscape', 'square']) {
      const spec = { template, aspectRatio, title:'末班车', subtitle:'下一站，海边',
        duration:3, resolution:'1080p', mobilePreview:false };
      const { diagnostics } = await preflightWebMotion({ spec, output });
      const label = template + ' ' + aspectRatio;
      assert.equal(diagnostics.sampleCount,12,label);
      assert.deepEqual(diagnostics.craftWarnings,[],label);
      assert.deepEqual(diagnostics.runtimeErrors ?? [],[],label);
      assert.equal(fs.existsSync(output),false,label);
    }
  }
});
