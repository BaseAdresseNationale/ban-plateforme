export class InvalidTargetKeyInput extends Error {
  constructor() {
    super('Invalid or inconsistent target-key input')
    this.name = 'InvalidTargetKeyInput'
  }
}
