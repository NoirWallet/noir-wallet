export class GasStationBindingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GasStationBindingError'
  }
}
