/** One limit for a whole live run: every request reserves its own maximum before it starts. */
export class Budget {
  private spent = 0;
  private reserved = 0;
  constructor(readonly limitUsd: number) {}
  get spentUsd() {
    return this.spent;
  }
  reserve(usd: number): boolean {
    if (this.spent + this.reserved + usd > this.limitUsd) return false;
    this.reserved += usd;
    return true;
  }
  settle(reservedUsd: number, actualUsd: number) {
    this.reserved -= reservedUsd;
    this.spent += actualUsd;
  }
}
