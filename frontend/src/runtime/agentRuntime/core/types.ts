export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_user'
  | 'freeze_requested'
  | 'frozen'
  | 'recovery_required'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type PendingActionKind =
  | 'ask_user'
  | 'tool_approval'
  | 'plan_approval'
  | 'staged_review'
  | 'human_acceptance'
  | 'recovery_decision';

export interface PendingAction {
  schema: 1;
  actionId: string;
  sessionId: string;
  runId: string;
  kind: PendingActionKind;
  status: 'pending' | 'resolved' | 'cancelled';
  title: string;
  message?: string;
  payload: JsonValue;
  resolution?: JsonValue;
  version: number;
  createdAt: number;
  resolvedAt?: number;
}

export type EffectKind = 'model' | 'tool' | 'workspace_commit' | 'verification';
export type EffectReplayPolicy = 'replay' | 'never' | 'atomic';

export interface RuntimeEffect {
  effectId: string;
  kind: EffectKind;
  name: string;
  replayPolicy: EffectReplayPolicy;
  input: JsonValue;
  startedAt: number;
}

export interface DraftCheckpoint {
  effectId: string;
  content: string;
  reasoning?: string;
  savedAt: number;
}

export interface ExecutionLease {
  runId: string;
  ownerId: string;
  epoch: number;
  acquiredAt: number;
  expiresAt: number;
}

export interface RunHandoff {
  token: string;
  fromOwnerId: string;
  preparedAt: number;
  sourceEpoch: number;
}

export interface RunSnapshot {
  schema: 1;
  sessionId: string;
  runId: string;
  status: RunStatus;
  version: number;
  input: JsonValue;
  result?: JsonValue;
  error?: string;
  freezeReason?: string;
  recoveryReason?: string;
  /** Last accepted lease epoch. It remains after the live lease is released. */
  leaseEpoch: number;
  /** Last executor owner, retained after lease release to enforce explicit handoff. */
  lastOwnerId: string;
  lease?: ExecutionLease;
  activeEffect?: RuntimeEffect;
  replayEffect?: RuntimeEffect;
  draft?: DraftCheckpoint;
  actions: Record<string, PendingAction>;
  pendingActionId?: string;
  handoff?: RunHandoff;
  createdAt: number;
  updatedAt: number;
}

export type RuntimeEvent =
  | { type: 'run.started'; at: number; snapshot: RunSnapshot }
  | { type: 'run.status_changed'; at: number; status: RunStatus; reason?: string }
  | { type: 'run.completed'; at: number; result?: JsonValue }
  | { type: 'run.failed'; at: number; error: string }
  | { type: 'run.cancelled'; at: number; reason?: string }
  | { type: 'lease.acquired'; at: number; lease: ExecutionLease }
  | { type: 'lease.released'; at: number; ownerId: string; epoch: number }
  | { type: 'effect.started'; at: number; effect: RuntimeEffect }
  | { type: 'effect.completed'; at: number; effectId: string; output?: JsonValue }
  | { type: 'effect.interrupted'; at: number; effect: RuntimeEffect; reason: string }
  | { type: 'draft.checkpointed'; at: number; draft: DraftCheckpoint }
  | { type: 'pending_action.created'; at: number; action: PendingAction }
  | {
      type: 'pending_action.resolved';
      at: number;
      actionId: string;
      resolution: JsonValue;
      actionVersion: number;
    }
  | { type: 'pending_action.cancelled'; at: number; actionId: string; reason?: string }
  | { type: 'handoff.prepared'; at: number; handoff: RunHandoff }
  | { type: 'handoff.accepted'; at: number; token: string; lease: ExecutionLease };

interface RunCommandBase {
  commandId: string;
  ownerId: string;
}

export type RuntimeCommand =
  | (RunCommandBase & {
      type: 'StartRun';
      sessionId: string;
      runId?: string;
      input: JsonValue;
    })
  | (RunCommandBase & {
      type: 'ResolvePendingAction';
      runId: string;
      actionId: string;
      actionVersion: number;
      resolution: JsonValue;
    })
  | (RunCommandBase & { type: 'RequestFreeze'; runId: string; reason?: string })
  | (RunCommandBase & { type: 'ThawRun'; runId: string })
  /** User-initiated continuation from a browser instance that replaced the frozen owner. */
  | (RunCommandBase & { type: 'TakeOverFrozenRun'; runId: string })
  /**
   * The browser host has independent persisted evidence that a turn reached
   * normal completion after a freeze request. It never resumes or replays work.
   */
  | (RunCommandBase & { type: 'FinalizeFrozenRun'; runId: string; result?: JsonValue })
  | (RunCommandBase & { type: 'CancelRun'; runId: string; reason?: string })
  | (RunCommandBase & { type: 'PrepareHandoff'; runId: string })
  | (RunCommandBase & { type: 'AcceptHandoff'; runId: string; token: string })
  | (RunCommandBase & { type: 'RenewLease'; runId: string })
  | (RunCommandBase & {
      type: 'RecordEffectStarted';
      runId: string;
      effect: Omit<RuntimeEffect, 'startedAt'>;
    })
  | (RunCommandBase & {
      type: 'RecordEffectCompleted';
      runId: string;
      effectId: string;
      output?: JsonValue;
    })
  | (RunCommandBase & {
      type: 'CheckpointDraft';
      runId: string;
      draft: Omit<DraftCheckpoint, 'savedAt'>;
    })
  | (RunCommandBase & {
      type: 'CreatePendingAction';
      runId: string;
      action: Omit<PendingAction, 'schema' | 'sessionId' | 'runId' | 'status' | 'version' | 'createdAt'>;
    })
  | (RunCommandBase & { type: 'CompleteRun'; runId: string; result?: JsonValue })
  | (RunCommandBase & { type: 'FailRun'; runId: string; error: string })
  | (RunCommandBase & { type: 'RequireRecovery'; runId: string; reason: string });

export interface RuntimeEnvelope {
  runId: string;
  sessionId: string;
  sequence: number;
  event: RuntimeEvent;
  snapshot: RunSnapshot;
}

export interface RuntimeCommandResult {
  commandId: string;
  snapshot: RunSnapshot;
  events: RuntimeEnvelope[];
  idempotent: boolean;
}

export interface RunSummary {
  sessionId: string;
  runId: string;
  status: RunStatus;
  pendingActionKind?: PendingActionKind;
  updatedAt: number;
}

/** Conversation/history container projected from its durable runs. */
export interface SessionSnapshot {
  schema: 1;
  sessionId: string;
  runIds: string[];
  activeRunId?: string;
  updatedAt: number;
}

export interface HostCapabilitySnapshot {
  hostKind: 'browser' | 'node' | string;
  files: readonly string[];
  scripts: readonly string[];
  network: readonly string[];
  verification: readonly string[];
  capturedAt: number;
}
