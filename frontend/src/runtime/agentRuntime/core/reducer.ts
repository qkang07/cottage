import { AgentRuntimeError } from './errors';
import type { RunSnapshot, RuntimeEvent } from './types';

const terminal = new Set<RunSnapshot['status']>([
  'completed',
  'failed',
  'cancelled',
]);

export const isTerminalRunStatus = (status: RunSnapshot['status']): boolean =>
  terminal.has(status);

export function applyRuntimeEvent(
  current: RunSnapshot | null,
  event: RuntimeEvent,
): RunSnapshot {
  if (event.type === 'run.started') return event.snapshot;
  if (!current) {
    throw new AgentRuntimeError('run_not_found', '运行不存在');
  }

  const next: RunSnapshot = {
    ...current,
    actions: { ...current.actions },
    version: current.version + 1,
    updatedAt: event.at,
  };

  switch (event.type) {
    case 'run.status_changed':
      next.status = event.status;
      if (event.status === 'freeze_requested' || event.status === 'frozen') {
        next.freezeReason = event.reason;
      }
      if (event.status === 'recovery_required') next.recoveryReason = event.reason;
      return next;
    case 'run.completed':
      next.status = 'completed';
      next.result = event.result;
      next.activeEffect = undefined;
      next.replayEffect = undefined;
      next.lease = undefined;
      return next;
    case 'run.failed':
      next.status = 'failed';
      next.error = event.error;
      next.activeEffect = undefined;
      next.lease = undefined;
      return next;
    case 'run.cancelled':
      next.status = 'cancelled';
      next.error = event.reason;
      next.activeEffect = undefined;
      next.lease = undefined;
      return next;
    case 'lease.acquired':
      next.lease = event.lease;
      next.leaseEpoch = event.lease.epoch;
      next.lastOwnerId = event.lease.ownerId;
      return next;
    case 'lease.released':
      if (
        next.lease?.ownerId === event.ownerId &&
        next.lease.epoch === event.epoch
      ) {
        next.lease = undefined;
      }
      return next;
    case 'effect.started':
      next.activeEffect = event.effect;
      if (next.replayEffect?.effectId === event.effect.effectId) {
        next.replayEffect = undefined;
      }
      return next;
    case 'effect.completed':
      if (next.activeEffect?.effectId === event.effectId) {
        next.activeEffect = undefined;
      }
      return next;
    case 'effect.interrupted':
      next.activeEffect = undefined;
      next.replayEffect = event.effect;
      return next;
    case 'draft.checkpointed':
      next.draft = event.draft;
      return next;
    case 'pending_action.created':
      next.actions[event.action.actionId] = event.action;
      next.pendingActionId = event.action.actionId;
      next.status = 'waiting_user';
      return next;
    case 'pending_action.resolved': {
      const action = next.actions[event.actionId];
      if (!action) {
        throw new AgentRuntimeError('action_not_found', '待处理动作不存在', {
          actionId: event.actionId,
        });
      }
      next.actions[event.actionId] = {
        ...action,
        status: 'resolved',
        resolution: event.resolution,
        version: event.actionVersion,
        resolvedAt: event.at,
      };
      next.pendingActionId = undefined;
      return next;
    }
    case 'pending_action.cancelled': {
      const action = next.actions[event.actionId];
      if (action) {
        next.actions[event.actionId] = {
          ...action,
          status: 'cancelled',
          resolvedAt: event.at,
        };
      }
      next.pendingActionId = undefined;
      return next;
    }
    case 'handoff.prepared':
      next.handoff = event.handoff;
      return next;
    case 'handoff.accepted':
      next.handoff = undefined;
      next.lease = event.lease;
      next.leaseEpoch = event.lease.epoch;
      next.lastOwnerId = event.lease.ownerId;
      return next;
  }
}

export function projectRuntimeEvents(
  current: RunSnapshot | null,
  events: readonly RuntimeEvent[],
): RunSnapshot {
  return events.reduce<RunSnapshot | null>(applyRuntimeEvent, current) as RunSnapshot;
}
