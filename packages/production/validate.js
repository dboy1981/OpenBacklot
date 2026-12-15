// 轻量结构校验：检查模型输出（或用户手工编辑的 JSON）是否符合约定的结构。
// 返回第一处问题的中文描述；没有问题返回 null。
export function shapeError(value, schema, path = '内容') {
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return `${path} 应为对象`;
      for (const key of schema.required || []) {
        if (!(key in value)) return `${path} 缺少字段 ${key}`;
      }
      for (const [key, sub] of Object.entries(schema.properties || {})) {
        if (key in value) {
          const err = shapeError(value[key], sub, `${path}.${key}`);
          if (err) return err;
        }
      }
      return null;
    }
    case 'array': {
      if (!Array.isArray(value)) return `${path} 应为列表`;
      for (let i = 0; i < value.length; i++) {
        const err = shapeError(value[i], schema.items, `${path}[${i}]`);
        if (err) return err;
      }
      return null;
    }
    case 'string':
      return typeof value === 'string' ? null : `${path} 应为文本`;
    case 'number':
      if (!Number.isFinite(value)) return `${path} 应为有限数值`;
      if (value < schema.minimum || value > schema.maximum) return `${path} 超出允许范围（${schema.minimum}–${schema.maximum}）`;
      return null;
    case 'integer':
      return Number.isInteger(value) ? null : `${path} 应为整数`;
    case 'boolean':
      return typeof value === 'boolean' ? null : `${path} 应为 true 或 false`;
    default:
      return null;
  }
}
