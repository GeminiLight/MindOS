/**
 * Tests for Result type utilities
 */

import { describe, it, expect } from 'vitest'
import { ok, err } from './result.js'

describe('Result', () => {
  describe('ok', () => {
    it('should create a successful result', () => {
      const result = ok(42)
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.value).toBe(42)
      }
    })
  })

  describe('err', () => {
    it('should create an error result', () => {
      const error = new Error('test error')
      const result = err(error)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toBe(error)
      }
    })
  })

})
