import test from 'node:test';
import assert from 'node:assert/strict';
import { compactMcpBody as compact } from '../apps/service/mcp-compact.js';
import { tools } from '../apps/service/mcp.js';

test('Standalone and inline inspections share the same lean evidence without changing the original', () => {
  const media = { id: 'img', slot: 'asset/阿岚/portrait', path: '/images/portrait.png' };
  const inspection = {
    media, context: { directorGuidelines: {
      brief: '完整导演总纲'.repeat(800), forbiddenMoves: ['晃动'],
      characterDirection: [{ name: '阿岚', stance: '主角' }, { name: '路人' }]
    } },
    frames: [{ path: '/frames/0.png', time: 0, url: '/api/frame' }],
    perception: { selection: { route: { modelId: 'selected' }, alternatives: ['unused'] } },
    findings: [{ id: 'blocker', level: 'block' }], checklist: { image: '依据' },
    requiredAestheticScores: ['composition'], denseCoverage: { nextStart: 15 }
  };
  const original = structuredClone(inspection);
  const args = { compactFrames: true };
  const standalone = compact('inspect_review_media', args, inspection);
  const inline = compact('attach_media', args, { media: { id: 'img' }, inspection });
  for (const result of [standalone, inline.inspection]) {
    assert.deepEqual(result.context.directorGuidelines.characterDirection, [{ name: '阿岚', stance: '主角' }]);
    assert.deepEqual(result.context.directorGuidelines.forbiddenMoves, ['晃动']);
    assert.equal(result.frameDirectory, '/frames');
    assert.deepEqual(result.frames, [{ file: '0.png', time: 0 }]);
    assert.deepEqual(result.perception.selection, { route: { modelId: 'selected' } });
    for (const key of ['findings', 'checklist', 'requiredAestheticScores', 'denseCoverage']) assert.deepEqual(result[key], original[key]);
    assert.ok(JSON.stringify(result).length < JSON.stringify(original).length / 4);
  }
  assert.equal(inline.media.path, media.path);
  assert.equal(inline.inspection.media, undefined);
  assert.deepEqual(compact('inspect_review_media', {includeGuidelines:true}, inspection).context, original.context);
  assert.deepEqual(inspection, original);
});

test('Generation preference reuse is caller-scoped and leaves the actual request and authorization intact', () => {
  const body = { preferences: [{rule:'自然光'}], preferenceKey: 'new', request: {prompt:'完整请求'},
    route: {ok:true}, permission: { confirmed: false }, reserved:false, handoffPreflight: { files: ['a'] } };
  for (const args of [{}, {knownPreferenceKey:'old'}]) assert.deepEqual(compact('prepare_generation', args, body), body);
  const {preferences, ...rest} = body;
  assert.deepEqual(compact('prepare_generation', {knownPreferenceKey:'new'}, body), {...rest, preferencesUnchanged:true});
});

test('Media summaries keep outstanding jobs, current versions, failed evidence and exact detail opt-in', () => {
  const inputs = { planId: 'plan', preferences: ['重复偏好'.repeat(900)] };
  const generation = { id: 'g', inputs, state: 'unknown', jobId:'j', route: { server:'m' } };
  const review = { id:'r', outcome:'fail', checks:{ visual: { conclusion:'fail', evidence:'0s 画面异常' } } };
  const media = { id:'v', inputs, state:'candidate', current:false, reviews:[{id:'old'},review] };
  const uses = { portrait: {versions:[media], generations:[generation]} };
  for (const [scope, body] of [['asset',{assets:[{uses}]}],['episode',{shots:[{uses}]}],['shot',{uses}]]) {
    const result = compact('get_media', {scope}, body);
    const slot = (result.assets?.[0] ?? result.shots?.[0] ?? result).uses.portrait;
    assert.deepEqual(slot.generations[0], {...generation, inputs:{planId:'plan'}});
    assert.deepEqual(slot.versions[0].reviews, [review]);
    assert.equal(slot.versions[0].current, false);
    assert.equal(compact('get_media', {scope,includeDetails:true}, body), body);
  }
  for (const [tool, body] of [['record_generation',{generation}],['record_review',{media,review}],['attach_media',{media}]]) {
    assert.doesNotMatch(JSON.stringify(compact(tool, {}, body)), /重复偏好/);
    assert.equal(compact(tool,{includeDetails:true},body),body);
    assert.equal(tools.find(t => t.name === tool).inputSchema.properties.includeDetails.type,'boolean');
  }
});
