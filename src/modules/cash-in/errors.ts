export class AppError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export class IdempotencyKeyReuseError extends AppError {
  constructor() {
    super(
      "Idempotency-Key was already used with a different request payload",
      "IDEMPOTENCY_KEY_REUSED",
      409,
    );
  }
}

export class ValidationAppError extends AppError {
  constructor(message: string) {
    super(message, "VALIDATION_ERROR", 400);
  }
}

export class NotFoundAppError extends AppError {
  constructor(message: string) {
    super(message, "NOT_FOUND", 404);
  }
}
