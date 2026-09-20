import { AgentRuntimeError } from './errors';
import { isTerminalRunStatus, projectRuntimeEvents } from './reducer';
import type { RuntimePorts } from './ports';
import type {
  ExecutionLease,
  HostCapabilitySnapshot,
  JsonValue,
  PendingAction,
  RunSnapshot,
  RuntimeCommand,
  RuntimeCommandResult,
  RuntimeEnvelope,
  RuntimeEvent,
  SessionSnapshot,
} from './types';

export type RuntimeSubscriber = (event: RuntimeEnvelope) => void;

const sameJson = (a: JsonValue | undefined, b: JsonValue | undefined): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const assertStorageId = (value: string, field: string): void => {
  if (!/^[A-Za-z0-9._:-]{1,160}$/.test(value) || value.includes('..')) {
    throw new AgentRuntimeError('invalid_identifier', `${field} 不是安全的持久化标识`);
  }
};

export class AgentRuntime {
  private readonly subscribers = new Set<RuntimeSubscriber>();
  private readonly leaseTtlMs: number;

  constructor(private readonly ports: RuntimePorts) {
    this.leaseTtlMs = ports.leaseTtlMs ?? 30_000;
  }

  subscribe(listener: RuntimeSubscriber): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  getSnapshot(runId: string): Promise<RunSnapshot | null> {
    return this.ports.store.load(runId);
  }

  eventsAfter(runId: string, sequence: number): Promise<RuntimeEnvelope[]> {
    return this.ports.store.eventsAfter(runId, sequence);
  }

  listSummaries() {
    return this.ports.store.listSummaries();
  }

  async getHostCapabilities(): Promise<HostCapabilitySnapshot> {
    return this.ports.capabilities?.snapshot() ?? {
      hostKind: 'unknown',
      files: [],
      scripts: [],
      network: [],
      verification: [],
      capturedAt: this.ports.clock.now(),
    };
  }

  async listSessions(): Promise<SessionSnapshot[]> {
    const summaries = await this.ports.store.listSummaries();
    const sessions = new Map<string, SessionSnapshot>();
    for (const summary of summaries) {
      const existing: SessionSnapshot = sessions.get(summary.sessionId) ?? {
        schema: 1 as const,
        sessionId: summary.sessionId,
        runIds: [],
        updatedAt: summary.updatedAt,
      };
      existing.runIds.push(summary.runId);
      existing.updatedAt = Math.max(existing.updatedAt, summary.updatedAt);
      if (!isTerminalRunStatus(summary.status)) existing.activeRunId = summary.runId;
      sessions.set(summary.sessionId, existing);
    }
    return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async dispatch(command: RuntimeCommand): Promise<RuntimeCommandResult> {
    assertStorageId(command.commandId, 'commandId');
    if ('runId' in command && command.runId) assertStorageId(command.runId, 'runId');
    if (command.type === 'StartRun') {
      assertStorageId(command.sessionId, 'sessionId');
      if (command.runId) assertStorageId(command.runId, 'runId');
    }
    if (command.type === 'StartRun') return this.startRun(command);

    const existing = await this.ports.store.readCommandResult(
      command.runId,
      command.commandId,
    );
    if (existing) return { ...existing, idempotent: true };

    const current = await this.ports.store.load(command.runId);
    if (!current) {
      throw new AgentRuntimeError('run_not_found', '运行不存在', {
        runId: command.runId,
      });
    }

    const { events, releaseLease } = await this.eventsForCommand(current, command);
    if (!events.length) {
      return {
        commandId: command.commandId,
        snapshot: current,
        events: [],
        idempotent: true,
      };
    }
    const committed = this.envelopes(current, events);
    const snapshot = committed[committed.length - 1]!.snapshot;
    try {
      await this.ports.store.append({
        expectedVersion: current.version,
        expectedLeaseEpoch: this.commandNeedsLease(command)
          ? current.lease?.epoch
          : undefined,
        snapshot,
        events: committed,
        commandId: command.commandId,
      });
    } catch (error) {
      const acquired = [...events]
        .reverse()
        .find((event): event is Extract<RuntimeEvent, { type: 'lease.acquired' }> =>
          event.type === 'lease.acquired');
      if (acquired) {
        const latest = await this.ports.store.load(current.runId).catch(() => null);
        const committed =
          latest?.lease?.ownerId === acquired.lease.ownerId &&
          latest.lease.epoch === acquired.lease.epoch;
        const preExisting =
          current.lease?.ownerId === acquired.lease.ownerId &&
          current.lease.epoch === acquired.lease.epoch;
        if (!committed && !preExisting) {
          await this.ports.leases.release(acquired.lease);
        }
      }
      throw error;
    }
    if (releaseLease && current.lease) {
      await this.ports.leases.release(current.lease);
    }
    for (const envelope of committed) this.publish(envelope);
    return {
      commandId: command.commandId,
      snapshot,
      events: committed,
      idempotent: false,
    };
  }

  private async startRun(
    command: Extract<RuntimeCommand, { type: 'StartRun' }>,
  ): Promise<RuntimeCommandResult> {
    const runId = command.runId ?? this.ports.ids.next();
    const existingCommand = await this.ports.store.readCommandResult(
      runId,
      command.commandId,
    );
    if (existingCommand) return { ...existingCommand, idempotent: true };
    const active = await this.ports.store.findActiveBySession(command.sessionId);
    if (active) {
      throw new AgentRuntimeError(
        'run_already_active',
        '当前会话已有未结束运行',
        { sessionId: command.sessionId, runId: active.runId },
      );
    }
    const now = this.ports.clock.now();
    const lease = await this.acquire(runId, command.ownerId, now);
    const snapshot: RunSnapshot = {
      schema: 1,
      sessionId: command.sessionId,
      runId,
      status: 'running',
      version: 1,
      input: command.input,
      leaseEpoch: lease.epoch,
      lastOwnerId: lease.ownerId,
      lease,
      actions: {},
      createdAt: now,
      updatedAt: now,
    };
    const started: RuntimeEvent = { type: 'run.started', at: now, snapshot };
    const envelope: RuntimeEnvelope = {
      runId,
      sessionId: command.sessionId,
      sequence: 1,
      event: started,
      snapshot,
    };
    try {
      await this.ports.store.create({
        expectedVersion: -1,
        snapshot,
        events: [envelope],
        commandId: command.commandId,
      });
    } catch (error) {
      await this.ports.leases.release(lease);
      throw error;
    }
    this.publish(envelope);
    return {
      commandId: command.commandId,
      snapshot,
      events: [envelope],
      idempotent: false,
    };
  }

  private async eventsForCommand(
    current: RunSnapshot,
    command: Exclude<RuntimeCommand, { type: 'StartRun' }>,
  ): Promise<{ events: RuntimeEvent[]; releaseLease: boolean }> {
    const now = this.ports.clock.now();
    const events: RuntimeEvent[] = [];
    let releaseLease = false;

    if (isTerminalRunStatus(current.status) && command.type !== 'ResolvePendingAction') {
      throw new AgentRuntimeError('invalid_transition', '运行已经结束');
    }

    switch (command.type) {
      case 'RequestFreeze': {
        if (current.status === 'frozen') return { events, releaseLease };
        if (!['running', 'queued', 'freeze_requested'].includes(current.status)) {
          throw new AgentRuntimeError('invalid_transition', '当前状态不能冻结');
        }
        events.push({
          type: 'run.status_changed',
          at: now,
          status: 'freeze_requested',
          reason: command.reason,
        });
        const effect = current.activeEffect;
        if (effect?.replayPolicy === 'atomic') {
          return { events, releaseLease };
        }
        await this.ports.control?.requestCancel(current.runId, effect?.effectId);
        if (effect?.replayPolicy === 'never') {
          const action = this.recoveryAction(
            current,
            '非幂等操作被中断，执行结果无法确认',
            now,
          );
          events.push(
            { type: 'pending_action.created', at: now, action },
            {
              type: 'run.status_changed',
              at: now,
              status: 'recovery_required',
              reason: action.message,
            },
          );
        } else {
          if (effect) {
            events.push({
              type: 'effect.interrupted',
              at: now,
              effect,
              reason: command.reason ?? '运行已冻结',
            });
          }
          events.push({
            type: 'run.status_changed',
            at: now,
            status: 'frozen',
            reason: command.reason,
          });
        }
        if (current.lease) {
          events.push({
            type: 'lease.released',
            at: now,
            ownerId: current.lease.ownerId,
            epoch: current.lease.epoch,
          });
          releaseLease = true;
        }
        return { events, releaseLease };
      }
      case 'ThawRun': {
        if (current.status !== 'frozen') {
          throw new AgentRuntimeError('invalid_transition', '只有已冻结运行可以解冻');
        }
        if (current.lastOwnerId !== command.ownerId) {
          throw new AgentRuntimeError('handoff_required', '跨宿主解冻前必须显式接管');
        }
        const lease = await this.acquire(
          current.runId,
          command.ownerId,
          now,
          current.handoff?.sourceEpoch ?? current.leaseEpoch,
        );
        events.push(
          { type: 'lease.acquired', at: now, lease },
          { type: 'run.status_changed', at: now, status: 'running' },
        );
        return { events, releaseLease };
      }
      case 'TakeOverFrozenRun': {
        if (current.status !== 'frozen') {
          throw new AgentRuntimeError('invalid_transition', '只有已冻结运行可以接管');
        }
        // A frozen run has released its lease. The user explicitly requested
        // continuation from this new browser instance, so acquire a fresh
        // lease instead of requiring an unavailable previous page to hand off.
        const lease = await this.acquire(
          current.runId,
          command.ownerId,
          now,
          current.handoff?.sourceEpoch ?? current.leaseEpoch,
        );
        events.push(
          { type: 'lease.acquired', at: now, lease },
          { type: 'run.status_changed', at: now, status: 'running' },
        );
        return { events, releaseLease };
      }
      case 'FinalizeFrozenRun': {
        if (current.status !== 'frozen') {
          throw new AgentRuntimeError('invalid_transition', '只有已冻结运行可以直接收敛为完成');
        }
        // The caller has independently established normal turn completion from
        // durable conversation state. Do not thaw or replay the interrupted
        // effect: both would repeat work the user has seen finish.
        events.push({ type: 'run.completed', at: now, result: command.result });
        return { events, releaseLease };
      }
      case 'CancelRun':
        await this.ports.control?.requestCancel(
          current.runId,
          current.activeEffect?.effectId,
        );
        if (current.pendingActionId) {
          events.push({
            type: 'pending_action.cancelled',
            at: now,
            actionId: current.pendingActionId,
            reason: command.reason,
          });
        }
        events.push({
          type: 'run.cancelled',
          at: now,
          reason: command.reason,
        });
        releaseLease = Boolean(current.lease);
        return { events, releaseLease };
      case 'PrepareHandoff': {
        if (current.status !== 'frozen') {
          throw new AgentRuntimeError('invalid_transition', '运行必须冻结后才能接管');
        }
        if (current.lastOwnerId !== command.ownerId) {
          throw new AgentRuntimeError('handoff_required', '只有上一执行宿主可以准备接管');
        }
        events.push({
          type: 'handoff.prepared',
          at: now,
          handoff: {
            token: this.ports.ids.next(),
            fromOwnerId: command.ownerId,
            preparedAt: now,
            sourceEpoch: current.leaseEpoch,
          },
        });
        return { events, releaseLease };
      }
      case 'AcceptHandoff': {
        if (current.status !== 'frozen' || current.handoff?.token !== command.token) {
          throw new AgentRuntimeError('handoff_invalid', '接管令牌无效或运行未冻结');
        }
        const lease = await this.acquire(
          current.runId,
          command.ownerId,
          now,
          current.handoff.sourceEpoch,
        );
        events.push(
          { type: 'handoff.accepted', at: now, token: command.token, lease },
          { type: 'run.status_changed', at: now, status: 'running' },
        );
        return { events, releaseLease };
      }
      case 'RenewLease': {
        this.assertOwner(current, command.ownerId, now);
        const lease = await this.ports.leases.renew(
          current.lease!,
          now,
          this.leaseTtlMs,
        );
        if (!lease) {
          throw new AgentRuntimeError('stale_lease', '执行租约已经失效');
        }
        events.push({ type: 'lease.acquired', at: now, lease });
        return { events, releaseLease };
      }
      case 'RecordEffectStarted':
        this.assertOwner(current, command.ownerId, now);
        if (current.status !== 'running' || current.activeEffect) {
          throw new AgentRuntimeError('invalid_transition', '当前不能开始新的 effect');
        }
        if (
          current.replayEffect?.effectId === command.effect.effectId &&
          (
            current.replayEffect.kind !== command.effect.kind ||
            current.replayEffect.name !== command.effect.name ||
            current.replayEffect.replayPolicy !== command.effect.replayPolicy ||
            !sameJson(current.replayEffect.input, command.effect.input)
          )
        ) {
          throw new AgentRuntimeError('replay_mismatch', '重放 effect 与原始持久化输入不一致');
        }
        events.push({
          type: 'effect.started',
          at: now,
          effect: { ...command.effect, startedAt: now },
        });
        return { events, releaseLease };
      case 'RecordEffectCompleted':
        this.assertOwner(current, command.ownerId, now);
        if (current.activeEffect?.effectId !== command.effectId) {
          throw new AgentRuntimeError('invalid_transition', 'effect 与当前运行状态不匹配');
        }
        events.push({
          type: 'effect.completed',
          at: now,
          effectId: command.effectId,
          output: command.output,
        });
        if (current.status === 'freeze_requested') {
          events.push({
            type: 'run.status_changed',
            at: now,
            status: 'frozen',
            reason: current.freezeReason,
          });
          if (current.lease) {
            events.push({
              type: 'lease.released',
              at: now,
              ownerId: current.lease.ownerId,
              epoch: current.lease.epoch,
            });
            releaseLease = true;
          }
        }
        return { events, releaseLease };
      case 'CheckpointDraft':
        this.assertOwner(current, command.ownerId, now);
        if (current.activeEffect?.effectId !== command.draft.effectId) {
          throw new AgentRuntimeError('invalid_transition', '草稿 checkpoint 与当前 effect 不匹配');
        }
        events.push({
          type: 'draft.checkpointed',
          at: now,
          draft: { ...command.draft, savedAt: now },
        });
        return { events, releaseLease };
      case 'CreatePendingAction': {
        this.assertOwner(current, command.ownerId, now);
        if (current.pendingActionId) {
          throw new AgentRuntimeError('invalid_transition', '当前已有待处理用户动作');
        }
        if (current.activeEffect) {
          throw new AgentRuntimeError('invalid_transition', '必须先结束当前 effect 才能等待用户');
        }
        const action: PendingAction = {
          ...command.action,
          schema: 1,
          sessionId: current.sessionId,
          runId: current.runId,
          status: 'pending',
          version: 1,
          createdAt: now,
        };
        events.push({ type: 'pending_action.created', at: now, action });
        if (current.lease) {
          events.push({
            type: 'lease.released',
            at: now,
            ownerId: current.lease.ownerId,
            epoch: current.lease.epoch,
          });
          releaseLease = true;
        }
        return { events, releaseLease };
      }
      case 'ResolvePendingAction': {
        const action = current.actions[command.actionId];
        if (!action) {
          throw new AgentRuntimeError('action_not_found', '待处理动作不存在');
        }
        if (action.status === 'resolved') {
          if (
            action.version === command.actionVersion &&
            sameJson(action.resolution, command.resolution)
          ) {
            return { events, releaseLease };
          }
          throw new AgentRuntimeError('action_version_conflict', '动作已经以其他结果解决');
        }
        if (action.status !== 'pending') {
          throw new AgentRuntimeError('invalid_transition', '待处理动作已经取消');
        }
        if (action.version !== command.actionVersion) {
          throw new AgentRuntimeError('action_version_conflict', '动作版本已经变化');
        }
        const lease = await this.acquire(
          current.runId,
          command.ownerId,
          now,
          current.leaseEpoch,
        );
        if (action.kind === 'recovery_decision' && current.activeEffect) {
          if (current.activeEffect.replayPolicy === 'replay') {
            events.push({
              type: 'effect.interrupted',
              at: now,
              effect: current.activeEffect,
              reason: '用户确认恢复后重新执行可重放 effect',
            });
          } else {
            events.push({
              type: 'effect.completed',
              at: now,
              effectId: current.activeEffect.effectId,
              output: { recovery: 'uncertain_effect_acknowledged' },
            });
          }
        }
        events.push(
          {
            type: 'pending_action.resolved',
            at: now,
            actionId: action.actionId,
            resolution: command.resolution,
            actionVersion: action.version + 1,
          },
          { type: 'lease.acquired', at: now, lease },
          { type: 'run.status_changed', at: now, status: 'running' },
        );
        return { events, releaseLease };
      }
      case 'CompleteRun':
        this.assertOwner(current, command.ownerId, now);
        if (current.activeEffect) {
          throw new AgentRuntimeError('invalid_transition', '必须先完成当前 effect 才能结束运行');
        }
        if (current.replayEffect) {
          throw new AgentRuntimeError(
            'replay_required',
            '仍有冻结前的 effect 尚未重放，不能完成运行',
          );
        }
        events.push({ type: 'run.completed', at: now, result: command.result });
        releaseLease = Boolean(current.lease);
        return { events, releaseLease };
      case 'FailRun':
        this.assertOwner(current, command.ownerId, now);
        events.push({ type: 'run.failed', at: now, error: command.error });
        releaseLease = Boolean(current.lease);
        return { events, releaseLease };
      case 'RequireRecovery': {
        if (current.pendingActionId) {
          throw new AgentRuntimeError('invalid_transition', '当前已有待处理用户动作');
        }
        if (
          current.lease &&
          current.lease.expiresAt > now &&
          current.lease.ownerId !== command.ownerId
        ) {
          throw new AgentRuntimeError('lease_unavailable', '运行仍由其他宿主持有，不能强制恢复');
        }
        const action = this.recoveryAction(current, command.reason, now);
        events.push(
          { type: 'pending_action.created', at: now, action },
          {
            type: 'run.status_changed',
            at: now,
            status: 'recovery_required',
            reason: command.reason,
          },
        );
        if (current.lease) {
          events.push({
            type: 'lease.released',
            at: now,
            ownerId: current.lease.ownerId,
            epoch: current.lease.epoch,
          });
          releaseLease = true;
        }
        return { events, releaseLease };
      }
    }
  }

  private recoveryAction(
    current: RunSnapshot,
    reason: string,
    now: number,
  ): PendingAction {
    return {
      schema: 1,
      actionId: this.ports.ids.next(),
      sessionId: current.sessionId,
      runId: current.runId,
      kind: 'recovery_decision',
      status: 'pending',
      title: '需要恢复决策',
      message: reason,
      payload: { reason },
      version: 1,
      createdAt: now,
    };
  }

  private commandNeedsLease(command: RuntimeCommand): boolean {
    return [
      'RecordEffectStarted',
      'RecordEffectCompleted',
      'CheckpointDraft',
      'CreatePendingAction',
      'CompleteRun',
      'FailRun',
      'RenewLease',
    ].includes(command.type);
  }

  private assertOwner(current: RunSnapshot, ownerId: string, now: number): void {
    if (
      !current.lease ||
      current.lease.ownerId !== ownerId ||
      current.lease.expiresAt <= now
    ) {
      throw new AgentRuntimeError('stale_lease', '当前宿主不再持有执行租约');
    }
  }

  private async acquire(
    runId: string,
    ownerId: string,
    now: number,
    minimumEpoch?: number,
  ): Promise<ExecutionLease> {
    const lease = await this.ports.leases.acquire({
      runId,
      ownerId,
      now,
      ttlMs: this.leaseTtlMs,
      minimumEpoch,
    });
    if (!lease) {
      throw new AgentRuntimeError('lease_unavailable', '运行正由其他宿主执行');
    }
    return lease;
  }

  private envelopes(
    current: RunSnapshot,
    events: RuntimeEvent[],
  ): RuntimeEnvelope[] {
    const envelopes: RuntimeEnvelope[] = [];
    let snapshot = current;
    let sequence = current.version + 1;
    for (const event of events) {
      snapshot = projectRuntimeEvents(snapshot, [event]);
      envelopes.push({
        runId: current.runId,
        sessionId: current.sessionId,
        sequence,
        event,
        snapshot,
      });
      sequence += 1;
    }
    return envelopes;
  }

  private publish(envelope: RuntimeEnvelope): void {
    for (const subscriber of this.subscribers) subscriber(envelope);
  }
}
