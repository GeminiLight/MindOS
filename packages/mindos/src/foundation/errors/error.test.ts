/**
 * Tests for error handling utilities
 */

import { describe, it, expect } from 'vitest'
import { AppError } from './base.js'
import { createError } from './factory.js'

describe('AppError', () => {
  it('should create error with message, code, and status', () => {
    const error = new AppError('Invalid input', 'VALIDATION_ERROR', 400)
    expect(error.message).toBe('Invalid input')
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.statusCode).toBe(400)
    expect(error.name).toBe('AppError')
  })

  it('should include context', () => {
    const context = { field: 'email', value: 'invalid' }
    const error = new AppError('Invalid email', 'VALIDATION_ERROR', 400, { context })
    expect(error.context).toEqual(context)
  })

  it('should include cause', () => {
    const cause = new Error('Original error')
    const error = new AppError('Wrapped error', 'INTERNAL_ERROR', 500, { cause })
    expect(error.cause).toBe(cause)
  })

  it('should include metadata with timestamp', () => {
    const error = new AppError('Test', 'INTERNAL_ERROR', 500)
    expect(error.metadata).toBeDefined()
    expect(error.metadata.timestamp).toBeTypeOf('number')
  })

  it('should serialize to JSON', () => {
    const error = new AppError('Resource not found', 'NOT_FOUND', 404, {
      context: { id: '123' },
    })
    const json = error.toJSON()
    expect(json.name).toBe('AppError')
    expect(json.message).toBe('Resource not found')
    expect(json.code).toBe('NOT_FOUND')
    expect(json.statusCode).toBe(404)
    expect(json.context).toEqual({ id: '123' })
    expect(json.metadata).toBeDefined()
  })

  it('should convert to user message', () => {
    const error = new AppError('Test error', 'INTERNAL_ERROR', 500)
    expect(error.toUserMessage()).toBe('Test error')
  })
})

describe('createError', () => {
  it('should create error with default message', () => {
    const error = createError('NOT_FOUND')
    expect(error.code).toBe('NOT_FOUND')
    expect(error.message).toBe('Resource not found')
    expect(error.statusCode).toBe(404)
  })

  it('should create error with custom message', () => {
    const error = createError('NOT_FOUND', 'User not found')
    expect(error.message).toBe('User not found')
  })

  it('should create error with context', () => {
    const error = createError('NOT_FOUND', 'User not found', {
      context: { userId: '123' },
    })
    expect(error.context).toEqual({ userId: '123' })
  })

  it('should include retryable metadata', () => {
    const error = createError('TIMEOUT')
    expect(error.metadata.retryable).toBe(true)
  })
})
