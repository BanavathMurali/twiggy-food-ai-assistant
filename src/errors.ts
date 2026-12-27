export class CommerceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus = 422,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CommerceError";
  }

  payload() {
    return { error: { code: this.code, message: this.message, details: this.details } };
  }
}
