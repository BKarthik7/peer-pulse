/** A noncredential identifier survives reloads in this tab, scoped to one institution meeting. */
export class MediaConnectionIdentity {
  private readonly key: string;
  private readonly storage?: Storage;
  private value: string;

  constructor(tenantId: string, sessionId: string, storage?: Storage) {
    this.key = `peer-pulse:media:${tenantId}:${sessionId}`;
    let previous: string | null = null;
    try { this.storage = storage ?? globalThis.sessionStorage; previous = this.storage?.getItem(this.key) ?? null; } catch {}
    this.value = previous && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(previous) ? previous : crypto.randomUUID();
    this.persist();
  }

  get current(): string { return this.value; }
  rotate(): string { this.value = crypto.randomUUID(); this.persist(); return this.value; }
  private persist() { try { this.storage?.setItem(this.key, this.value); } catch {} }
}
