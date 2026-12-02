/**
 * Error factory utilities
 */

import { AppError } from './base.js'
import type { ErrorCode, ErrorContext, ErrorMetadata } from './types.js'
import { ERROR_STATUS_CODES, ERROR_MESSAGES } from './codes.js'

/**
 * Create an AppError from error code
 */
export function createError(
  code: ErrorCode,
  message?: string,
  options?: {
    context?: ErrorContext
    cause?: Error
    metadata?: Partial<ErrorMetadata>
  }
): AppError {
  const statusCode = ERROR_STATUS_CODES[code]
  const defaultMessage = ERROR_MESSAGES[code]

  return new AppError(
    message ?? defaultMessage,
    code,
    statusCode,
    {
      ...options,
      metadata: {
        ...options?.metadata,
        retryable: isRetryableError(code),
        retryAfter: getRetryDelay(code),
      },
    }
  )
}

/**
 * Check if error code is retryable
 */
function isRetryableError(code: ErrorCode): boolean {
  return [
    'SERVICE_UNAVAILABLE',
    'TIMEOUT',
    'NETWORK_ERROR',
  ].includes(code)
}

/**
 * Get retry delay for error code
 */
function getRetryDelay(code: ErrorCode): number {
  switch (code) {
    case 'RATE_LIMIT_EXCEEDED':
      return 60000 // 1 minute
    case 'SERVICE_UNAVAILABLE':
      return 5000 // 5 seconds
    case 'TIMEOUT':
      return 1000 // 1 second
    case 'NETWORK_ERROR':
      return 2000 // 2 seconds
    default:
      return 0
  }
}
