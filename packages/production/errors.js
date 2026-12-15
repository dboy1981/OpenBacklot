// 制作规则抛出的错误。这里不收发 HTTP：code 表明是哪类问题，status 是服务层可以直接用的状态码。
const STATUS = { INVALID: 400, NOT_FOUND: 404, CONFLICT: 409 };
export class ProductionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProductionError';
    this.code = code;
    this.status = STATUS[code] || 500;
  }
}

// 输入不符合规则：内容要改了再交。
export class InvalidError extends ProductionError {
  constructor(message) {
    super('INVALID', message);
    this.name = 'InvalidError';
  }
}

export const invalid = (message) => new InvalidError(message);
export const conflict = (message) => new ProductionError('CONFLICT', message);
export const notFound = (message) => new ProductionError('NOT_FOUND', message);
