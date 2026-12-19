export class PermanentWriterError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PermanentWriterError'
  }
}

export class InvalidBalError extends TypeError {
  constructor(message = 'BAL invalide') {
    super(message)
    this.name = 'InvalidBalError'
  }
}

export const isPermanentWriterError = (error: unknown) =>
  error instanceof PermanentWriterError ||
  error instanceof InvalidBalError ||
  (typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ['22P02', '22003', '23514'].includes(String(error.code)))
