/** The only owner of browser timers. Create one per component and dispose it with the component, so nothing fires late. */
export class Timers {
  private live = new Set<number>();
  after(ms: number, fn: () => void): () => void {
    const id = window.setTimeout(() => {
      this.live.delete(id);
      fn();
    }, ms);
    this.live.add(id);
    return () => this.cancel(id);
  }
  every(ms: number, fn: () => void): () => void {
    const id = window.setInterval(fn, ms);
    this.live.add(id);
    return () => this.cancel(id);
  }
  sleep(ms: number): Promise<void> {
    return new Promise(ok => this.after(ms, ok));
  }
  dispose(): void {
    for (const id of [...this.live]) this.cancel(id);
  }
  private cancel(id: number): void {
    window.clearTimeout(id);
    window.clearInterval(id);
    this.live.delete(id);
  }
}
