export class InvalidTargetKeyInput extends Error {
  constructor(readonly limit?: 'body' | 'calculation' | 'rows') {
    super('Invalid or inconsistent target-key input')
    this.name = 'InvalidTargetKeyInput'
  }
}
