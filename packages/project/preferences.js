// The same record format is used in the project database and the local workspace database.
// Keep the precedence separate from the preference snapshot used by the order ledger.
export function preferenceContext(preferences) {
  return { preferences, ...(preferences?.length && { preferencePriority: ['current_request', 'project', 'global'] }) };
}

export const preferenceSchema = `CREATE TABLE IF NOT EXISTS creative_preferences(
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, value TEXT NOT NULL, actor TEXT NOT NULL, source TEXT)`;

export const preferenceStages = {
  all: '所有创作环节', edit: '纯剪辑', director: '导演设定', outline: '大纲', assets: '设定库', episode: '剧本', story_state: '剧情状态',
  blocking: '场面调度', storyboard: '分镜', image: '出图', video: '出片', voice: '配音'
};

export function preferenceStore(db, ProjectError, schema = 'main') {
  const table = schema === 'pref_workspace' ? 'pref_workspace.creative_preferences' : 'main.creative_preferences';
  const shape = row => row && { id: row.id, version: row.version, source: row.source ? JSON.parse(row.source) : null, ...JSON.parse(row.value) };
  return {
    list: () => db.prepare(`SELECT * FROM ${table} ORDER BY rowid DESC`).all().map(shape),
    save(input, actor) {
      const invalid = message => { throw new ProjectError('INVALID', message); };
      if (typeof input.id !== 'string' || !/^[\w-]{1,80}$/.test(input.id)) invalid('偏好需要稳定编号');
      if (!Object.hasOwn(preferenceStages, input.stage)) invalid('请选择适用环节');
      const field = (name, max, required = false) => {
        const value = input[name] ?? '';
        if (typeof value !== 'string' || value.length > max || (required && !value.trim())) invalid('偏好字段无效：' + name);
        return value.trim();
      };
      if (typeof input.enabled !== 'boolean' || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) invalid('请核对偏好状态与版本');
      const value = JSON.stringify({ stage: input.stage, rule: field('rule', 1200, true), condition: field('condition', 240), enabled: input.enabled });
      const next = input.expectedVersion + 1;
      let source = null;
      if (input.source != null) {
        if (!['revision','media','note','suggestion','publish'].includes(input.source.kind) || typeof input.source.id !== 'string' || !/^[\w-]{1,80}$/.test(input.source.id)) invalid('反馈来源无效');
        source = JSON.stringify({ kind: input.source.kind, id: input.source.id });
      }
      if (next === 1) db.prepare(`INSERT INTO ${table} VALUES(?,1,?,?,?) ON CONFLICT(id) DO NOTHING`).run(input.id, value, actor, source);
      else db.prepare(`UPDATE ${table} SET version=?,value=?,actor=? WHERE id=? AND version=?`).run(next,value,actor,input.id,input.expectedVersion);
      const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(input.id);
      if (row?.version !== next || row.value !== value) throw new ProjectError('CONFLICT', '偏好已变更，请刷新后编辑');
      return shape(row);
    }
  };
}

export function preferenceStage(kind) {
  if (['board','shot_expression','shot_prompt'].includes(kind)) return 'storyboard';
  return kind;
}
