import { AgentRuntimeError } from './errors';
import { isTerminalRunStatus } from './reducer';
import type {
  ExecutionLease,
  RunSnapshot,
  RunSummary,
  RuntimeEnvelope,
} from './types';
import type {
  LeaseManager,
  RunStore,
  RunStoreCommit,
  StoredCommandResult,
} from './ports';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

interface MemoryRunRecord {
  snapshot: RunSnapshot;
  events: RuntimeEnvelope[];
  commands: Map<string, StoredCommandResult>;
}

export class InMemoryRunStore implements RunStore {
  private readonly records = new Map<string, MemoryRunRecord>();

  async load(runId: string): Promise<RunSnapshot | null> {
    const value = this.records.get(runId)?.snapshot;
    return value ? clone(value) : null;
  }

  async findActiveBySession(sessionId: string): Promise<RunSnapshot | null> {
    for (const record of this.records.values()) {
      if (
        record.snapshot.sessionId === sessionId &&
        !isTerminalRunStatus(record.snapshot.status)
      ) {
        return clone(record.snapshot);
      }
    }
    return null;
  }

  async listSummaries(): Promise<RunSummary[]> {
    return [...this.records.values()]
      .map(({ snapshot }) => ({
        sessionId: snapshot.sessionId,
        runId: snapshot.runId,
        status: snapshot.status,
        pendingActionKind: snapshot.pendingActionId
          ? snapshot.actions[snapshot.pendingActionId]?.kind
          : undefined,
        updatedAt: snapshot.updatedAt,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async readCommandResult(
    runId: string,
    commandId: string,
  ): Promise<StoredCommandResult | null> {
    const result = this.records.get(runId)?.commands.get(commandId);
    return result ? clone(result) : null;
  }

  async create(commit: RunStoreCommit): Promise<void> {
    if (this.records.has(commit.snapshot.runId)) {
      throw new AgentRuntimeError('version_conflict', '运行已存在');
    }
    if (await this.findActiveBySession(commit.snapshot.sessionId)) {
      throw new AgentRuntimeError('run_already_active', '当前会话已有未结束运行');
    }
    const result = {
      commandId: commit.commandId,
      snapshot: clone(commit.snapshot),
      events: clone(commit.events),
    };
    this.records.set(commit.snapshot.runId, {
      snapshot: clone(commit.snapshot),
      events: clone(commit.events),
      commands: new Map([[commit.commandId, result]]),
    });
  }

  async append(commit: RunStoreCommit): Promise<void> {
    const record = this.records.get(commit.snapshot.runId);
    if (!record) throw new AgentRuntimeError('run_not_found', '运行不存在');
    if (record.snapshot.version !== commit.expectedVersion) {
      throw new AgentRuntimeError('version_conflict', '运行版本已变化', {
        expected: commit.expectedVersion,
        actual: record.snapshot.version,
      });
    }
    if (
      commit.expectedLeaseEpoch !== undefined &&
      record.snapshot.lease?.epoch !== commit.expectedLeaseEpoch
    ) {
      throw new AgentRuntimeError('stale_lease', '执行租约已经失效');
    }
    record.snapshot = clone(commit.snapshot);
    record.events.push(...clone(commit.events));
    record.commands.set(commit.commandId, {
      commandId: commit.commandId,
      snapshot: clone(commit.snapshot),
      events: clone(commit.events),
    });
  }

  async eventsAfter(runId: string, sequence: number): Promise<RuntimeEnvelope[]> {
    return clone(
      (this.records.get(runId)?.events ?? []).filter(
        (event) => event.sequence > sequence,
      ),
    );
  }
}

export class InMemoryLeaseManager implements LeaseManager {
  private readonly leases = new Map<string, ExecutionLease>();
  private readonly epochs = new Map<string, number>();

  async acquire(input: {
    runId: string;
    ownerId: string;
    now: number;
    ttlMs: number;
    minimumEpoch?: number;
  }): Promise<ExecutionLease | null> {
    const current = this.leases.get(input.runId);
    if (current && current.expiresAt > input.now && current.ownerId !== input.ownerId) {
      return null;
    }
    if (current && current.expiresAt > input.now && current.ownerId === input.ownerId) {
      return { ...current };
    }
    const epoch = Math.max(
      (this.epochs.get(input.runId) ?? 0) + 1,
      (input.minimumEpoch ?? 0) + 1,
    );
    const lease: ExecutionLease = {
      runId: input.runId,
      ownerId: input.ownerId,
      epoch,
      acquiredAt: input.now,
      expiresAt: input.now + input.ttlMs,
    };
    this.epochs.set(input.runId, epoch);
    this.leases.set(input.runId, lease);
    return { ...lease };
  }

  async renew(
    lease: ExecutionLease,
    now: number,
    ttlMs: number,
  ): Promise<ExecutionLease | null> {
    const current = this.leases.get(lease.runId);
    if (current?.ownerId !== lease.ownerId || current.epoch !== lease.epoch) return null;
    const renewed = { ...current, expiresAt: now + ttlMs };
    this.leases.set(lease.runId, renewed);
    return { ...renewed };
  }

  async release(lease: ExecutionLease): Promise<void> {
    const current = this.leases.get(lease.runId);
    if (current?.ownerId === lease.ownerId && current.epoch === lease.epoch) {
      this.leases.delete(lease.runId);
    }
  }

  async current(runId: string): Promise<ExecutionLease | null> {
    const lease = this.leases.get(runId);
    return lease ? { ...lease } : null;
  }
}
