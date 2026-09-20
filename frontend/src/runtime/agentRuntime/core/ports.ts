import type {
  ExecutionLease,
  HostCapabilitySnapshot,
  JsonValue,
  RunSnapshot,
  RunSummary,
  RuntimeEnvelope,
  RuntimeEffect,
} from './types';

export interface ModelPort {
  invoke(input: JsonValue, signal?: AbortSignalLike): Promise<JsonValue>;
}

export interface ToolPort {
  invoke(name: string, input: JsonValue, signal?: AbortSignalLike): Promise<JsonValue>;
}

export interface WorkspacePort {
  read(path: string): Promise<Uint8ArrayLike | null>;
  write(path: string, data: Uint8ArrayLike, expectedHash?: string): Promise<void>;
}

export interface HashPort {
  digest(data: Uint8ArrayLike): Promise<string>;
}

export interface SecretPort {
  get(name: string): Promise<string | null>;
}

export interface CapabilityCatalogPort {
  snapshot(): Promise<HostCapabilitySnapshot>;
}

export interface EffectExecutionPort {
  execute(effect: RuntimeEffect): Promise<JsonValue | undefined>;
}

/** Structural substitutes keep Core free of DOM and Node ambient types. */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export interface Uint8ArrayLike {
  readonly length: number;
  readonly [index: number]: number;
}

export interface RuntimeClock {
  now(): number;
}

export interface RuntimeIdGenerator {
  next(): string;
}

export interface RunStoreCommit {
  expectedVersion: number;
  expectedLeaseEpoch?: number;
  snapshot: RunSnapshot;
  events: RuntimeEnvelope[];
  commandId: string;
}

export interface StoredCommandResult {
  commandId: string;
  snapshot: RunSnapshot;
  events: RuntimeEnvelope[];
}

export interface RunStore {
  load(runId: string): Promise<RunSnapshot | null>;
  findActiveBySession(sessionId: string): Promise<RunSnapshot | null>;
  listSummaries(): Promise<RunSummary[]>;
  readCommandResult(runId: string, commandId: string): Promise<StoredCommandResult | null>;
  create(commit: RunStoreCommit): Promise<void>;
  append(commit: RunStoreCommit): Promise<void>;
  eventsAfter(runId: string, sequence: number): Promise<RuntimeEnvelope[]>;
}

export interface LeaseManager {
  acquire(input: {
    runId: string;
    ownerId: string;
    now: number;
    ttlMs: number;
    minimumEpoch?: number;
  }): Promise<ExecutionLease | null>;
  renew(lease: ExecutionLease, now: number, ttlMs: number): Promise<ExecutionLease | null>;
  release(lease: ExecutionLease): Promise<void>;
  current(runId: string): Promise<ExecutionLease | null>;
}

export interface RuntimeControlPort {
  requestCancel(runId: string, effectId?: string): void | Promise<void>;
}

export interface RuntimePorts {
  store: RunStore;
  leases: LeaseManager;
  clock: RuntimeClock;
  ids: RuntimeIdGenerator;
  model?: ModelPort;
  tools?: ToolPort;
  workspace?: WorkspacePort;
  hash?: HashPort;
  secrets?: SecretPort;
  capabilities?: CapabilityCatalogPort;
  effects?: EffectExecutionPort;
  control?: RuntimeControlPort;
  leaseTtlMs?: number;
}
