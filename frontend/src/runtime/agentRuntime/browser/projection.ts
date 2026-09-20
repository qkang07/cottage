import type {
  RunSnapshot,
  RuntimeEndpoint,
  RuntimeEnvelope,
} from '@open-cottage/agent-runtime-core';

export class RuntimeProjection {
  private readonly snapshots = new Map<string, RunSnapshot>();
  private readonly listeners = new Set<(snapshot: RunSnapshot) => void>();
  private unsubscribe?: () => void;
  private endpoint?: RuntimeEndpoint;
  private pollTimer?: ReturnType<typeof setInterval>;
  private readonly catchingUp = new Map<string, Promise<void>>();

  connect(endpoint: RuntimeEndpoint): () => void {
    this.unsubscribe?.();
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.catchingUp.clear();
    this.endpoint = endpoint;
    const unsubscribe = endpoint.subscribe((event) => {
      void this.acceptWithCatchup(endpoint, event).catch(() => undefined);
    });
    this.unsubscribe = unsubscribe;
    this.pollTimer = setInterval(() => {
      if (this.endpoint === endpoint) void this.synchronize().catch(() => undefined);
    }, 5_000);
    void this.synchronize().catch(() => undefined);
    return () => {
      unsubscribe();
      if (this.unsubscribe === unsubscribe) {
        this.unsubscribe = undefined;
        this.endpoint = undefined;
        if (this.pollTimer) clearInterval(this.pollTimer);
        this.pollTimer = undefined;
      }
    };
  }

  async synchronize(): Promise<void> {
    const endpoint = this.endpoint;
    if (!endpoint) return;
    for (const summary of await endpoint.listSummaries()) {
      if (this.endpoint !== endpoint) return;
      const snapshot = await endpoint.getSnapshot(summary.runId);
      if (this.endpoint !== endpoint) return;
      if (!snapshot) continue;
      const current = this.snapshots.get(summary.runId);
      if (!current || current.version < snapshot.version) {
        this.snapshots.set(summary.runId, snapshot);
        for (const listener of this.listeners) listener(snapshot);
      }
    }
  }

  private acceptWithCatchup(
    source: RuntimeEndpoint,
    envelope: RuntimeEnvelope,
  ): Promise<void> {
    const previous = this.catchingUp.get(envelope.runId) ?? Promise.resolve();
    const next = previous.then(async () => {
      if (this.endpoint !== source) return;
      const current = this.snapshots.get(envelope.runId);
      if (current && envelope.sequence > current.version + 1) {
        const missedEvents = await source.eventsAfter(envelope.runId, current.version);
        if (this.endpoint !== source) return;
        for (const missed of missedEvents) {
          this.accept(missed);
        }
      }
      if (this.endpoint !== source) return;
      this.accept(envelope);
    });
    this.catchingUp.set(envelope.runId, next);
    const cleanup = () => {
      if (this.catchingUp.get(envelope.runId) === next) this.catchingUp.delete(envelope.runId);
    };
    void next.then(cleanup, cleanup);
    return next;
  }

  accept(envelope: RuntimeEnvelope): void {
    const current = this.snapshots.get(envelope.runId);
    if (current && current.version >= envelope.snapshot.version) return;
    this.snapshots.set(envelope.runId, envelope.snapshot);
    for (const listener of this.listeners) listener(envelope.snapshot);
  }

  get(runId: string): RunSnapshot | undefined {
    return this.snapshots.get(runId);
  }

  subscribe(listener: (snapshot: RunSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
