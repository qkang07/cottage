import {
  AgentRuntime,
  InProcessRuntimeEndpoint,
  type JsonValue,
  type PendingActionKind,
  type HostCapabilitySnapshot,
  type RunSnapshot,
  type RunSummary,
  type EffectKind,
  type EffectReplayPolicy,
  type RuntimeEndpoint,
} from '@open-cottage/agent-runtime-core';
import {
  BrowserLeaseManager,
  BrowserRunStore,
  RuntimeProjection,
  createWebLockRunner,
  type BrowserRuntimeStorage,
} from '@open-cottage/agent-runtime-browser';
import { workspace } from '../workspace/FileSystemWorkspace';
import { browserAgentHostRegistry } from './browserAgentHost';

const ownerId = `browser:${crypto.randomUUID()}`;
const withLock = createWebLockRunner();
const storage: BrowserRuntimeStorage = {
  readText: (path) => workspace.readCottageText(path),
  writeText: (path, value) => workspace.writeCottageText(path, value),
  listFiles: (prefix) => workspace.listCottageFiles(prefix),
  withLock,
};

const store = new BrowserRunStore(storage);
const browserHostCapabilities = (): HostCapabilitySnapshot => ({
  hostKind: 'browser',
  files: ['File System Access API 或虚拟工作区，经已注册工具访问'],
  scripts: ['隔离 Web Worker；仅可调用注入的 api.* 与 cottage.*'],
  network: ['fetch、已配置搜索 provider、Cottage Service（按当前工具可用性）'],
  verification: ['浏览器 Worker 验证器与人工验收'],
  capturedAt: Date.now(),
});
const runtime = new AgentRuntime({
  store,
  leases: new BrowserLeaseManager(storage),
  clock: { now: () => Date.now() },
  ids: { next: () => crypto.randomUUID() },
  capabilities: { snapshot: async () => browserHostCapabilities() },
  control: {
    requestCancel: async (runId) => {
      const snapshot = await store.load(runId);
      if (snapshot) browserAgentHostRegistry.get(snapshot.sessionId)?.agent.abort();
    },
  },
});

const embeddedEndpoint: RuntimeEndpoint = new InProcessRuntimeEndpoint(runtime);
let endpoint: RuntimeEndpoint = embeddedEndpoint;
let embeddedHostActive = true;
const projection = new RuntimeProjection();
let disconnectProjection = projection.connect(endpoint);
const queues = new Map<string, Promise<unknown>>();
const heartbeatTimers = new Map<string, ReturnType<typeof setInterval>>();
const draftCheckpoints = new Map<string, { at: number; signature: string }>();
const DRAFT_CHECKPOINT_INTERVAL_MS = 1_000;

const enqueue = <T>(sessionId: string, operation: () => Promise<T>): Promise<T> => {
  const previous = queues.get(sessionId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  queues.set(sessionId, next);
  const cleanup = () => {
    if (queues.get(sessionId) === next) queues.delete(sessionId);
  };
  void next.then(cleanup, cleanup);
  return next;
};

const commandId = (kind: string): string => `${kind}:${crypto.randomUUID()}`;

function stopHeartbeat(sessionId: string): void {
  const timer = heartbeatTimers.get(sessionId);
  if (timer) clearInterval(timer);
  heartbeatTimers.delete(sessionId);
}

function startHeartbeat(sessionId: string, runId: string): void {
  stopHeartbeat(sessionId);
  heartbeatTimers.set(
    sessionId,
    setInterval(() => {
      void enqueue(sessionId, () =>
        endpoint.dispatch({
          type: 'RenewLease',
          commandId: commandId('renew'),
          ownerId,
          runId,
        }),
      ).catch(async () => {
        stopHeartbeat(sessionId);
        const snapshot = await endpoint.getSnapshot(runId).catch(() => null);
        if (!snapshot || !['queued', 'running', 'freeze_requested'].includes(snapshot.status)) return;
        if (
          snapshot.lease?.ownerId === ownerId &&
          snapshot.lease.expiresAt > Date.now()
        ) {
          startHeartbeat(sessionId, runId);
          return;
        }
        await endpoint.dispatch({
          type: 'RequireRecovery',
          commandId: commandId('lease-expired'),
          ownerId,
          runId,
          reason: '浏览器宿主未能续租，继续执行前需要恢复确认',
        }).catch(() => undefined);
      });
    },
    10_000,
  ));
}

async function activeRun(sessionId: string): Promise<RunSnapshot | null> {
  const summaries = await endpoint.listSummaries();
  const summary = summaries.find(
    (item) =>
      item.sessionId === sessionId &&
      !['completed', 'failed', 'cancelled'].includes(item.status),
  );
  return summary ? endpoint.getSnapshot(summary.runId) : null;
}

async function resolvePending(
  run: RunSnapshot,
  resolution: JsonValue = { source: 'legacy_browser_adapter' },
): Promise<RunSnapshot> {
  if (!run.pendingActionId) return run;
  const action = run.actions[run.pendingActionId];
  if (!action || action.status !== 'pending') return run;
  return (
    await endpoint.dispatch({
      type: 'ResolvePendingAction',
      commandId: commandId('resolve-legacy-action'),
      ownerId,
      runId: run.runId,
      actionId: action.actionId,
      actionVersion: action.version,
      resolution,
    })
  ).snapshot;
}

export function setBrowserRuntimeEndpoint(
  next: RuntimeEndpoint,
  options: { embedded?: boolean } = {},
): void {
  endpoint = next;
  embeddedHostActive = options.embedded ?? false;
  disconnectProjection();
  disconnectProjection = projection.connect(endpoint);
}

export function getBrowserRuntimeEndpoint(): RuntimeEndpoint {
  return endpoint;
}

export function getRuntimeHostCapabilities(): Promise<HostCapabilitySnapshot> {
  return endpoint.getHostCapabilities().catch((error) => {
    if (embeddedHostActive) return browserHostCapabilities();
    throw error;
  });
}

export function listRuntimeSummaries(): Promise<RunSummary[]> {
  return endpoint.listSummaries();
}

export function getRuntimeSnapshot(runId: string): Promise<RunSnapshot | null> {
  return endpoint.getSnapshot(runId);
}

export function subscribeRuntimeSnapshots(
  listener: (snapshot: RunSnapshot) => void,
): () => void {
  const unsubscribe = projection.subscribe(listener);
  void projection.synchronize().catch(() => undefined);
  return unsubscribe;
}

export function resolveRuntimePendingAction(
  sessionId: string,
  resolution: JsonValue,
): Promise<void> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (!current?.pendingActionId) return;
    const action = current.actions[current.pendingActionId];
    if (!action || action.status !== 'pending') return;
    const resumed = await endpoint.dispatch({
      type: 'ResolvePendingAction',
      commandId: commandId('resolve-action'),
      ownerId,
      runId: current.runId,
      actionId: action.actionId,
      actionVersion: action.version,
      resolution,
    });
    startHeartbeat(sessionId, resumed.snapshot.runId);
  });
}

export function startLegacyEffect(
  sessionId: string,
  kind: EffectKind,
  name: string,
  replayPolicy: EffectReplayPolicy,
  input: JsonValue = {},
): Promise<void> {
  return enqueue(sessionId, async () => {
    let current = await activeRun(sessionId);
    if (!current || current.status !== 'running') return;
    if (current.activeEffect?.kind === kind && current.activeEffect.name === name) return;
    if (current.activeEffect) {
      current = (
        await endpoint.dispatch({
          type: 'RecordEffectCompleted',
          commandId: commandId('effect-boundary'),
          ownerId,
          runId: current.runId,
          effectId: current.activeEffect.effectId,
        })
      ).snapshot;
    }
    if (current.status === 'frozen' || current.status === 'recovery_required') {
      stopHeartbeat(sessionId);
      return;
    }
    await endpoint.dispatch({
      type: 'RecordEffectStarted',
      commandId: commandId('effect-start'),
      ownerId,
      runId: current.runId,
      effect: {
        effectId:
          current.replayEffect?.kind === kind && current.replayEffect.name === name
            ? current.replayEffect.effectId
            : crypto.randomUUID(),
        kind,
        name,
        replayPolicy,
        input:
          current.replayEffect?.kind === kind && current.replayEffect.name === name
            ? current.replayEffect.input
            : input,
      },
    });
  });
}

export function completeLegacyEffect(sessionId: string): Promise<void> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (!current?.activeEffect || !['running', 'freeze_requested'].includes(current.status)) return;
    const completed = await endpoint.dispatch({
      type: 'RecordEffectCompleted',
      commandId: commandId('effect-complete'),
      ownerId,
      runId: current.runId,
      effectId: current.activeEffect.effectId,
    });
    if (completed.snapshot.status === 'frozen') {
      stopHeartbeat(sessionId);
      browserAgentHostRegistry.get(sessionId)?.agent.abort();
    }
  });
}

export function checkpointLegacyDraft(
  sessionId: string,
  content: string,
  reasoning?: string,
  force = false,
): Promise<void> {
  const now = Date.now();
  const signature = `${content}\u0000${reasoning ?? ''}`;
  const previous = draftCheckpoints.get(sessionId);
  if (!force && previous?.signature === signature) return Promise.resolve();
  if (!force && previous && now - previous.at < DRAFT_CHECKPOINT_INTERVAL_MS) {
    return Promise.resolve();
  }
  const checkpoint = { at: now, signature };
  draftCheckpoints.set(sessionId, checkpoint);
  const operation = enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (!current?.activeEffect || current.status !== 'running') {
      if (draftCheckpoints.get(sessionId) === checkpoint) {
        draftCheckpoints.delete(sessionId);
      }
      return;
    }
    await endpoint.dispatch({
      type: 'CheckpointDraft',
      commandId: commandId('draft'),
      ownerId,
      runId: current.runId,
      draft: {
        effectId: current.activeEffect.effectId,
        content,
        reasoning,
      },
    });
  });
  return operation.catch((error) => {
    if (draftCheckpoints.get(sessionId) === checkpoint) {
      draftCheckpoints.delete(sessionId);
    }
    throw error;
  });
}

export async function auditExpiredRuntimeRuns(): Promise<void> {
  const now = Date.now();
  const summaries = await endpoint.listSummaries();
  for (const summary of summaries) {
    if (!['queued', 'running', 'freeze_requested'].includes(summary.status)) continue;
    await enqueue(summary.sessionId, async () => {
      const snapshot = await endpoint.getSnapshot(summary.runId);
      if (!snapshot?.lease || snapshot.lease.expiresAt > now) return;
      await endpoint.dispatch({
        type: 'RequireRecovery',
        commandId: commandId('audit-expired'),
        ownerId,
        runId: summary.runId,
        reason: '上一个执行宿主的租约已过期，接管前需要恢复确认',
      });
    });
  }
}

export function beginLegacyRun(sessionId: string, input: JsonValue): Promise<void> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (current?.status === 'frozen') {
      const thawed = await endpoint.dispatch({
        type: 'TakeOverFrozenRun',
        commandId: commandId('new-turn-thaw'),
        ownerId,
        runId: current.runId,
      });
      startHeartbeat(sessionId, thawed.snapshot.runId);
      return;
    }
    if (current) return;
    const started = await endpoint.dispatch({
      type: 'StartRun',
      commandId: commandId('start'),
      ownerId,
      sessionId,
      input,
    });
    startHeartbeat(sessionId, started.snapshot.runId);
  });
}

export function completeLegacyRun(sessionId: string): Promise<void> {
  return enqueue(sessionId, async () => {
    let current = await activeRun(sessionId);
    if (!current) return;
    if (current.pendingActionId) return;
    if (current.status === 'frozen') {
      await finalizeObservedFrozenRun(sessionId, current);
      return;
    }
    if (current.status === 'recovery_required') return;
    if (current.replayEffect) {
      await endpoint.dispatch({
        type: 'RequireRecovery',
        commandId: commandId('replay-not-observed'),
        ownerId,
        runId: current.runId,
        reason: '恢复后的执行没有到达原 effect 重放边界，需要用户检查后决定是否继续',
      });
      stopHeartbeat(sessionId);
      return;
    }
    if (current.activeEffect) {
      current = (
        await endpoint.dispatch({
          type: 'RecordEffectCompleted',
          commandId: commandId('effect-before-complete'),
          ownerId,
          runId: current.runId,
          effectId: current.activeEffect.effectId,
        })
      ).snapshot;
    }
    if (current.status === 'frozen' || current.status === 'recovery_required') {
      stopHeartbeat(sessionId);
      return;
    }
    await endpoint.dispatch({
      type: 'CompleteRun',
      commandId: commandId('complete'),
      ownerId,
      runId: current.runId,
    });
    stopHeartbeat(sessionId);
    draftCheckpoints.delete(sessionId);
  });
}

/**
 * Marks a frozen run complete only after the browser host has independently
 * observed the associated Agent turn finish. It must not be used as a generic
 * recovery shortcut: unfinished work remains frozen/recoverable.
 */
async function finalizeObservedFrozenRun(sessionId: string, run: RunSnapshot): Promise<void> {
  await endpoint.dispatch({
    type: 'FinalizeFrozenRun',
    commandId: commandId('finalize-frozen-complete'),
    ownerId,
    runId: run.runId,
    result: { source: 'legacy_browser_adapter', observedCompletion: true },
  });
  stopHeartbeat(sessionId);
  draftCheckpoints.delete(sessionId);
}

/** Reconciles a persisted frozen marker after the caller proved the turn ended. */
export function finalizeLegacyCompletedSession(sessionId: string): Promise<void> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (current?.status !== 'frozen' || current.pendingActionId) return;
    await finalizeObservedFrozenRun(sessionId, current);
  });
}

export function failLegacyRun(sessionId: string, error: unknown): Promise<void> {
  return enqueue(sessionId, async () => {
    let current = await activeRun(sessionId);
    if (!current) return;
    if (current.pendingActionId) return;
    if (current.status === 'frozen' || current.status === 'recovery_required') return;
    if (current.activeEffect) {
      current = (
        await endpoint.dispatch({
          type: 'RecordEffectCompleted',
          commandId: commandId('effect-before-fail'),
          ownerId,
          runId: current.runId,
          effectId: current.activeEffect.effectId,
        })
      ).snapshot;
    }
    if (current.status === 'frozen' || current.status === 'recovery_required') {
      stopHeartbeat(sessionId);
      return;
    }
    await endpoint.dispatch({
      type: 'FailRun',
      commandId: commandId('fail'),
      ownerId,
      runId: current.runId,
      error: error instanceof Error ? error.message : String(error),
    });
    stopHeartbeat(sessionId);
    draftCheckpoints.delete(sessionId);
  });
}

export function cancelLegacyRun(sessionId: string, reason: string): Promise<void> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (!current) return;
    await endpoint.dispatch({
      type: 'CancelRun',
      commandId: commandId('cancel'),
      ownerId,
      runId: current.runId,
      reason,
    });
    stopHeartbeat(sessionId);
    draftCheckpoints.delete(sessionId);
  });
}

export function setLegacyPendingAction(
  sessionId: string,
  pending: boolean,
  kind: PendingActionKind = 'tool_approval',
): Promise<void> {
  return enqueue(sessionId, async () => {
    let current = await activeRun(sessionId);
    if (!current) return;
    if (pending && !current.pendingActionId && current.status === 'running') {
      if (current.activeEffect) {
        current = (
          await endpoint.dispatch({
            type: 'RecordEffectCompleted',
            commandId: commandId('effect-before-pending'),
            ownerId,
            runId: current.runId,
            effectId: current.activeEffect.effectId,
          })
        ).snapshot;
      }
      await endpoint.dispatch({
        type: 'CreatePendingAction',
        commandId: commandId('pending'),
        ownerId,
        runId: current.runId,
        action: {
          actionId: crypto.randomUUID(),
          kind,
          title: kind === 'ask_user' ? '等待回答' : '等待批准',
          payload: { source: 'legacy_browser_adapter' },
        },
      });
      stopHeartbeat(sessionId);
      return;
    }
    if (
      !pending &&
      current.pendingActionId &&
      current.actions[current.pendingActionId]?.kind !== 'recovery_decision'
    ) {
      current = await resolvePending(current);
      startHeartbeat(sessionId, current.runId);
    }
  });
}

export function requireLegacyRecovery(sessionId: string, reason: string): Promise<void> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (!current) return;
    if (current.pendingActionId) return;
    await endpoint.dispatch({
      type: 'RequireRecovery',
      commandId: commandId('legacy-recovery'),
      ownerId,
      runId: current.runId,
      reason,
    });
    stopHeartbeat(sessionId);
  });
}

export function freezeLegacyRun(sessionId: string, reason: string): Promise<void> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (!current || !['queued', 'running', 'freeze_requested'].includes(current.status)) return;
    const frozen = await endpoint.dispatch({
      type: 'RequestFreeze',
      commandId: commandId('freeze'),
      ownerId,
      runId: current.runId,
      reason,
    });
    if (frozen.snapshot.status === 'freeze_requested') {
      startHeartbeat(sessionId, current.runId);
    } else {
      stopHeartbeat(sessionId);
    }
  });
}

export function thawLegacyRun(sessionId: string): Promise<RunSnapshot | null> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (!current || current.status !== 'frozen') return null;
    const thawed = await endpoint.dispatch({
      // The button is an explicit user decision to continue. A page reload
      // creates a new browser ownerId, so it must be allowed to take over a
      // frozen lease instead of asking the closed page to prepare a handoff.
      type: 'TakeOverFrozenRun',
      commandId: commandId('thaw'),
      ownerId,
      runId: current.runId,
    });
    startHeartbeat(sessionId, thawed.snapshot.runId);
    return thawed.snapshot;
  });
}

export function prepareLegacyResume(sessionId: string): Promise<boolean> {
  return enqueue(sessionId, async () => {
    let current = await activeRun(sessionId);
    if (!current) return true;
    if (current.status === 'recovery_required') return false;
    if (current.pendingActionId) return false;
    if (current.status === 'frozen') {
      current = (
        await endpoint.dispatch({
          type: 'ThawRun',
          commandId: commandId('resume'),
          ownerId,
          runId: current.runId,
        })
      ).snapshot;
    }
    if (current.status !== 'running') return false;
    startHeartbeat(sessionId, current.runId);
    return true;
  });
}

export function resolveLegacyRecovery(
  sessionId: string,
  decision: 'resume' | 'cancel',
): Promise<RunSnapshot | null> {
  return enqueue(sessionId, async () => {
    const current = await activeRun(sessionId);
    if (!current || current.status !== 'recovery_required') return null;
    if (decision === 'cancel') {
      const cancelled = await endpoint.dispatch({
        type: 'CancelRun',
        commandId: commandId('cancel-recovery'),
        ownerId,
        runId: current.runId,
        reason: '用户取消了需要恢复的运行',
      });
      stopHeartbeat(sessionId);
      return cancelled.snapshot;
    }
    const resumed = await resolvePending(current, {
      source: 'legacy_browser_adapter',
      decision: 'resume',
    });
    startHeartbeat(sessionId, resumed.runId);
    return resumed;
  });
}

export function migrateLegacyRun(
  sessionId: string,
  input: JsonValue,
  pendingKind?: PendingActionKind,
): Promise<void> {
  return enqueue(sessionId, async () => {
    if (await activeRun(sessionId)) return;
    const started = await endpoint.dispatch({
      type: 'StartRun',
      commandId: commandId('migrate-start'),
      ownerId,
      sessionId,
      input,
    });
    if (pendingKind) {
      await endpoint.dispatch({
        type: 'CreatePendingAction',
        commandId: commandId('migrate-pending'),
        ownerId,
        runId: started.snapshot.runId,
        action: {
          actionId: crypto.randomUUID(),
          kind: pendingKind,
          title: pendingKind === 'staged_review' ? '等待审阅暂存改动' : '等待处理历史动作',
          payload: { migrated: true },
        },
      });
      stopHeartbeat(sessionId);
      return;
    }
    await endpoint.dispatch({
      type: 'RequireRecovery',
      commandId: commandId('migrate-recovery'),
      ownerId,
      runId: started.snapshot.runId,
      reason: '旧版会话在执行中被中断，需要确认恢复方式',
    });
    stopHeartbeat(sessionId);
  });
}

export function ensureLegacyCompletedSession(sessionId: string): Promise<void> {
  return enqueue(sessionId, async () => {
    if ((await endpoint.listSummaries()).some((item) => item.sessionId === sessionId)) {
      return;
    }
    const started = await endpoint.dispatch({
      type: 'StartRun',
      commandId: commandId('migrate-completed-start'),
      ownerId,
      sessionId,
      input: { source: 'legacy_completed_session' },
    });
    await endpoint.dispatch({
      type: 'CompleteRun',
      commandId: commandId('migrate-completed-finish'),
      ownerId,
      runId: started.snapshot.runId,
      result: { migrated: true },
    });
  });
}

async function freezeEmbeddedRunsForBackground(): Promise<void> {
  if (!embeddedHostActive || endpoint !== embeddedEndpoint) return;
  const summaries = await endpoint.listSummaries();
  for (const summary of summaries) {
    if (!['queued', 'running', 'freeze_requested'].includes(summary.status)) continue;
    const hosted = browserAgentHostRegistry.get(summary.sessionId)?.agent;
    if (hosted) {
      const draft = hosted.getInFlightDraftCheckpoint();
      await checkpointLegacyDraft(
        summary.sessionId,
        draft.content,
        draft.reasoning,
        true,
      );
    }
    await freezeLegacyRun(
      summary.sessionId,
      '浏览器页面进入后台，内嵌运行时已在持久化边界冻结',
    );
  }
}

if (typeof document !== 'undefined') {
  const freezeForPageRisk = () => {
    if (document.visibilityState === 'hidden') {
      void freezeEmbeddedRunsForBackground().catch(() => undefined);
    }
  };
  document.addEventListener('visibilitychange', freezeForPageRisk);
  window.addEventListener('pagehide', () => {
    void freezeEmbeddedRunsForBackground().catch(() => undefined);
  });
}

export { ownerId as browserRuntimeOwnerId };
