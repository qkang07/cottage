import type { RuntimeClock } from './ports';
import type { AgentRuntime } from './runtime';

/** Host feeds streaming deltas here; only throttled drafts become durable. */
export class DraftCheckpointWriter {
  private readonly lastSaved = new Map<string, number>();

  constructor(
    private readonly runtime: AgentRuntime,
    private readonly clock: RuntimeClock,
    private readonly intervalMs = 1_000,
  ) {}

  async offer(input: {
    runId: string;
    ownerId: string;
    effectId: string;
    content: string;
    reasoning?: string;
    force?: boolean;
  }): Promise<boolean> {
    const now = this.clock.now();
    const previous = this.lastSaved.get(input.runId) ?? 0;
    if (!input.force && now - previous < this.intervalMs) return false;
    await this.runtime.dispatch({
      type: 'CheckpointDraft',
      commandId: `draft:${input.effectId}:${now}`,
      ownerId: input.ownerId,
      runId: input.runId,
      draft: {
        effectId: input.effectId,
        content: input.content,
        reasoning: input.reasoning,
      },
    });
    this.lastSaved.set(input.runId, now);
    return true;
  }
}
