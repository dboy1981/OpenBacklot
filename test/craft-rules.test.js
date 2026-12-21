import test from 'node:test';
import assert from 'node:assert/strict';
import { craftRules, temporalWarnings } from '../packages/media/craft-rules.js';
import { DELIVERY_PROFILES } from '../packages/production/delivery-profiles.js';
import { selectContactSheetTimes } from '../apps/service/edit-inspect.js';
import { validateMotionSpec } from '../apps/service/edit-motion.js';

test('craft rules use delivery profiles and fall back to caption-aware margins', () => {
  const screen = { width: 1080, height: 1920 };
  for (const [deliveryProfile, profile] of Object.entries(DELIVERY_PROFILES)) {
    const rules = craftRules({ ...screen, deliveryProfile });
    assert.deepEqual(rules.safeArea, profile.safeArea);
    assert.equal(rules.maxCps, profile.subtitles.maxCps);
    assert.equal(rules.minFontPx, 24);
  }
  assert.equal(craftRules(screen).safeArea.bottom,.08);
  assert.equal(craftRules({ ...screen, captions:true }).safeArea.bottom,.20);
  assert.equal(craftRules({ ...screen, respectSafeArea:false }).safeArea,null);
  for (const invalid of [{ deliveryProfile:'missing' },{ mobilePreview:0 },{ autoFix:'all' },{ respectSafeArea:1 }])
    assert.throws(() => validateMotionSpec(invalid));
});

test('M02–M05 respect short cues, blank intervals, static shots, stills and transparent layers', () => {
  const samples = Array.from({length:20}, (_,i) => ({
    at:i/4, blank:i===0 || i===4 || i===5, changed:[1,4,6].includes(i),
    nodes:i===19 ? [{target:'title',text:'下一班列车将驶向哪里'}] : []
  }));
  const check = opts => temporalWarnings(samples,craftRules({width:720,height:1280}),{duration:5,template:'custom_html',...opts});
  const warnings = check({});
  assert.deepEqual(warnings.map(w => w.code).sort(),['M02','M03','M04','M05']);
  assert.deepEqual(warnings.find(w => w.code==='M05').end,1.5);
  assert.equal(warnings.find(w => w.code==='M03').start,1.5);
  assert.ok(warnings.find(w => w.code==='M02').suggestedPatch.duration>5);
  assert.deepEqual(check({transparent:true}).map(w=>w.code),['M02']);
  assert.deepEqual(check({still:true}).map(w=>w.code),['M04']);
});

test('mobile selection includes speed-adjusted midpoints, overlay and bookends, capped at twelve', () => {
  const select = opts => selectContactSheetTimes({mode:'mobile_readability',duration:10,...opts}).times;
  assert.deepEqual(select({clips:[{start:2,end:10,speed:2},{start:0,end:6,speed:1}],overlays:[{start:4,end:6}]}),[.05,2,5,7,9.85]);
  const many = select({overlays:Array.from({length:30},(_,i)=>({start:i/4,end:(i+1)/4}))});
  assert.equal(many.length,12);
  assert.equal(many.at(-1),9.85);
});
