/** A bounded retry sequence, reset only after useful state has been recovered. */
export class ReconnectBudget {
  private attempt = 0;
  constructor(private readonly delays: readonly number[] = [500, 1000, 2000, 5000, 5000]) {
    if (delays.length > 10 || delays.some(delay => !Number.isFinite(delay) || delay < 0)) throw new Error('Reconnect delays must be a finite sequence of nonnegative durations.');
  }
  next(): number | undefined { return this.delays[this.attempt++]; }
  reset(): void { this.attempt = 0; }
}
