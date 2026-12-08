export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, options: { statusCode: number; code: string }) {
    super(message);
    this.name = 'AppError';
    this.statusCode = options.statusCode;
    this.code = options.code;
  }
}
