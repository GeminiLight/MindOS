/**
 * Base error class for all MindOS errors
 */

import type { ErrorCode, ErrorContext, ErrorMetadata } from './types.js'

/**
 * Base application error
 */
export class AppError extends Error {
  /** Error code */
  public readonly code: ErrorCode

  /** HTTP status code */
  public readonly statusCode: number

  /** Error context */
  public readonly context?: ErrorContext

  /** Error metadata */
  public readonly metadata: ErrorMetadata

  /** Original error (if wrapped) */
  public override readonly cause?: Error

  constructor(
    message: string,
    code: ErrorCode,
    statusCode: number,
    options?: {
      context?: ErrorContext
      cause?: Error
      metadata?: Partial<ErrorMetadata>
    }
  ) {
    super(message)
    this.name = this.constructor.name
    this.code = code
    this.statusCode = statusCode
    this.context = options?.context
    this.cause = options?.cause
    this.metadata = {
      timestamp: Date.now(),
      ...options?.metadata,
    }

    // Maintain proper stack trace
    Error.captureStackTrace(this, this.constructor)
  }

  /**
   * Convert error to JSON
   */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      message: this.message,
      code: this.code,
      statusCode: this.statusCode,
      context: this.context,
      metadata: this.metadata,
      stack: this.stack,
    }
  }

  /**
   * Convert error to user-friendly message
   */
  toUserMessage(): string {
    return this.message
  }
}
