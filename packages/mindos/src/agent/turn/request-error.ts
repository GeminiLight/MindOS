/**
 * A turn that cannot start because of its request (bad input, a limit, a
 * conflict with the session). Hosts answer it as an HTTP error with the same
 * status and `{ ok: false, error: { code, message, issueCode } }` body the Web
 * host uses, instead of opening a 200 stream that only carries an error.
 */
export type MindosTurnRequestErrorCode = 'INVALID_REQUEST' | 'CONFLICT';

export class MindosTurnRequestError extends Error {
  constructor(
    readonly status: 400 | 409 | 413,
    readonly code: MindosTurnRequestErrorCode,
    message: string,
    readonly issueCode?: string,
  ) {
    super(message);
    this.name = 'MindosTurnRequestError';
  }

  toBody(): { ok: false; error: { code: MindosTurnRequestErrorCode; message: string; issueCode?: string } } {
    return { ok: false, error: { code: this.code, message: this.message, ...(this.issueCode ? { issueCode: this.issueCode } : {}) } };
  }
}
