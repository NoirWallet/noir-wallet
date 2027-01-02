export class RetryScheduler {
  private generation = 0
  private attempt = 0
  private timer?: ReturnType<typeof setTimeout>
  private running = false

  constructor(
    private readonly retry: () => Promise<boolean>,
    private readonly delay: (attempt: number) => number
  ) {}

  schedule(): void {
    if (this.timer !== undefined || this.running) return
    const generation = this.generation
    this.timer = setTimeout(async () => {
      this.timer = undefined
      this.running = true
      let retry = false
      try {
        retry = await this.retry()
      } catch {
        retry = false
      }
      if (this.generation !== generation) return
      this.running = false
      if (retry) {
        this.attempt++
        this.schedule()
      } else this.attempt = 0
    }, this.delay(this.attempt))
  }

  reset(): void {
    this.generation++
    this.attempt = 0
    this.running = false
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
