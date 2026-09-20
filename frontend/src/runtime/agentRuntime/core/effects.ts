import { AgentRuntimeError } from './errors';
import type { AgentRuntime } from './runtime';
import type { EffectExecutionPort } from './ports';
import type { RuntimeEffect } from './types';

/**
 * Executes model/tool/workspace effects only after their durable `started`
 * record exists, and records `completed` before any caller advances context.
 */
export class PersistentEffectCoordinator {
  constructor(
    private readonly runtime: AgentRuntime,
    private readonly executor: EffectExecutionPort,
  ) {}

  async execute(
    runId: string,
    ownerId: string,
    effect: Omit<RuntimeEffect, 'startedAt'>,
  ) {
    const current = await this.runtime.getSnapshot(runId);
    if (!current) throw new AgentRuntimeError('run_not_found', '运行不存在');
    if (current.status !== 'running') {
      throw new AgentRuntimeError('invalid_transition', '运行不在可执行状态');
    }
    const durable = current.replayEffect?.effectId === effect.effectId
      ? { ...effect, input: current.replayEffect.input }
      : effect;
    const started = await this.runtime.dispatch({
      type: 'RecordEffectStarted',
      commandId: `effect-start:${effect.effectId}:${current.version}`,
      ownerId,
      runId,
      effect: {
        effectId: durable.effectId,
        kind: durable.kind,
        name: durable.name,
        replayPolicy: durable.replayPolicy,
        input: durable.input,
      },
    });
    const recorded = started.snapshot.activeEffect;
    if (!recorded) throw new AgentRuntimeError('invalid_transition', 'effect 未持久化');
    const output = await this.executor.execute(recorded);
    return this.runtime.dispatch({
      type: 'RecordEffectCompleted',
      commandId: `effect-complete:${effect.effectId}:${started.snapshot.version}`,
      ownerId,
      runId,
      effectId: effect.effectId,
      output,
    });
  }
}
