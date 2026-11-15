export class AutopilotError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'AutopilotError';
    this.code = code;
    this.details = details;
  }
}
