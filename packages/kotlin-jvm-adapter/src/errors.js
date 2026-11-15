export const KOTLIN_ERROR_CODES = Object.freeze({
  CONFIG_INVALID: 'ERR_KOTLIN_CONFIG_INVALID',
  TOOLCHAIN_INVALID: 'ERR_KOTLIN_TOOLCHAIN_INVALID',
  CLASSPATH_INVALID: 'ERR_KOTLIN_CLASSPATH_INVALID',
  SEMANTIC_REJECTED: 'ERR_KOTLIN_SEMANTIC_REJECTED'
});
export class KotlinJvmAdapterError extends Error {
  constructor(code) { super(code); this.name = 'KotlinJvmAdapterError'; this.code = code; }
}
export function fail(code) { throw new KotlinJvmAdapterError(code); }
