import type { ExecutionLease, LeaseManager } from '@open-cottage/agent-runtime-core';
import type { BrowserRuntimeStorage } from './storage';

const pathFor = (runId: string): string =>
  `runtime/v1/leases/${encodeURIComponent(runId)}.json`;
const parse = (text: string | null): ExecutionLease | null =>
  text == null || text.trim() === '' ? null : (JSON.parse(text) as ExecutionLease);

export class BrowserLeaseManager implements LeaseManager {
  constructor(private readonly storage: BrowserRuntimeStorage) {}

  acquire(input: {
    runId: string;
    ownerId: string;
    now: number;
    ttlMs: number;
    minimumEpoch?: number;
  }): Promise<ExecutionLease | null> {
    return this.storage.withLock(`runtime-lease:${input.runId}`, async () => {
      const current = parse(await this.storage.readText(pathFor(input.runId)));
      if (current && current.expiresAt > input.now && current.ownerId !== input.ownerId) {
        return null;
      }
      if (current && current.expiresAt > input.now && current.ownerId === input.ownerId) {
        return current;
      }
      const lease: ExecutionLease = {
        runId: input.runId,
        ownerId: input.ownerId,
        epoch: Math.max((current?.epoch ?? 0) + 1, (input.minimumEpoch ?? 0) + 1),
        acquiredAt: input.now,
        expiresAt: input.now + input.ttlMs,
      };
      await this.storage.writeText(pathFor(input.runId), `${JSON.stringify(lease, null, 2)}\n`);
      return lease;
    });
  }

  renew(lease: ExecutionLease, now: number, ttlMs: number): Promise<ExecutionLease | null> {
    return this.storage.withLock(`runtime-lease:${lease.runId}`, async () => {
      const current = parse(await this.storage.readText(pathFor(lease.runId)));
      if (current?.ownerId !== lease.ownerId || current.epoch !== lease.epoch) return null;
      const renewed = { ...current, expiresAt: now + ttlMs };
      await this.storage.writeText(pathFor(lease.runId), `${JSON.stringify(renewed, null, 2)}\n`);
      return renewed;
    });
  }

  release(lease: ExecutionLease): Promise<void> {
    return this.storage.withLock(`runtime-lease:${lease.runId}`, async () => {
      const current = parse(await this.storage.readText(pathFor(lease.runId)));
      if (current?.ownerId !== lease.ownerId || current.epoch !== lease.epoch) return;
      await this.storage.writeText(
        pathFor(lease.runId),
        `${JSON.stringify({ ...current, expiresAt: 0 }, null, 2)}\n`,
      );
    });
  }

  async current(runId: string): Promise<ExecutionLease | null> {
    return parse(await this.storage.readText(pathFor(runId)));
  }
}
