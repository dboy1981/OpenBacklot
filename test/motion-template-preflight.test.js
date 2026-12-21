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

test('a lost browser is retried once only for built-in local preflight', {
  skip: !findChrome() || process.platform === 'win32' ? '需要 Chrome 和 POSIX shell' : false
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ob-chrome-exit-'));
  const wrapper = path.join(dir,'browser');
  const saved = process.env.OPENBACKLOT_CHROME;
  const chrome = findChrome();
  const savedReal = process.env.OB_TEST_REAL_CHROME;
  process.env.OB_TEST_REAL_CHROME = chrome;
  const restore = () => {
    if (savedReal == null) delete process.env.OB_TEST_REAL_CHROME;
    else process.env.OB_TEST_REAL_CHROME = savedReal;
    if (saved == null) delete process.env.OPENBACKLOT_CHROME;
    else process.env.OPENBACKLOT_CHROME = saved;
    fs.rmSync(dir,{recursive:true,force:true});
  };
  t.after(restore);
  // Linux can reopen the process during initialization. Exit after reading the first
  // command, so the failure comes from Chrome's closed pipe, not an invalid binary.
  const attempts = process.platform === 'linux' && process.env.OPENBACKLOT_CHROME_NO_SANDBOX !== '1' ? 2 : 1;
  const log = wrapper+'.log';
  fs.writeFileSync(wrapper,[
    '#!/bin/sh', 'echo launch >> "$0.log"',
    'if [ "$(wc -l < "$0.log")" -le '+attempts+' ]; then',
    '  dd bs=1 count=1 <&3 2>/dev/null', '  exit 7', 'fi',
    'exec "$OB_TEST_REAL_CHROME" "$@"'
  ].join('\n'),{mode:0o700});
  process.env.OPENBACKLOT_CHROME=wrapper;
  const output=path.join(dir,'preview.png');
  const result=await preflightWebMotion({spec:{template:'title_card',title:'末班车',duration:1,mobilePreview:false},output});
  assert.equal(result.diagnostics.browserRestarts,1);
  assert.equal(fs.existsSync(output),false);
  fs.truncateSync(log,0);
  await assert.rejects(preflightWebMotion({spec:{template:'custom_html',html:'<body>test</body>',duration:1},output}),
    {code:'OB_CANVAS_CLOSED'});
  assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,attempts);
});
