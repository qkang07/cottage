import type { AgentRuntime, RuntimeSubscriber } from './runtime';
import type {
  RunSnapshot,
  RunSummary,
  SessionSnapshot,
  HostCapabilitySnapshot,
  RuntimeCommand,
  RuntimeCommandResult,
  RuntimeEnvelope,
} from './types';

export interface RuntimeEndpoint {
  dispatch(command: RuntimeCommand): Promise<RuntimeCommandResult>;
  getSnapshot(runId: string): Promise<RunSnapshot | null>;
  eventsAfter(runId: string, sequence: number): Promise<RuntimeEnvelope[]>;
  listSummaries(): Promise<RunSummary[]>;
  listSessions(): Promise<SessionSnapshot[]>;
  getHostCapabilities(): Promise<HostCapabilitySnapshot>;
  subscribe(listener: RuntimeSubscriber): () => void;
}

export class InProcessRuntimeEndpoint implements RuntimeEndpoint {
  constructor(private readonly runtime: AgentRuntime) {}

  dispatch(command: RuntimeCommand): Promise<RuntimeCommandResult> {
    return this.runtime.dispatch(command);
  }

  getSnapshot(runId: string): Promise<RunSnapshot | null> {
    return this.runtime.getSnapshot(runId);
  }

  eventsAfter(runId: string, sequence: number): Promise<RuntimeEnvelope[]> {
    return this.runtime.eventsAfter(runId, sequence);
  }

  listSummaries(): Promise<RunSummary[]> {
    return this.runtime.listSummaries();
  }

  listSessions(): Promise<SessionSnapshot[]> {
    return this.runtime.listSessions();
  }

  getHostCapabilities(): Promise<HostCapabilitySnapshot> {
    return this.runtime.getHostCapabilities();
  }

  subscribe(listener: RuntimeSubscriber): () => void {
    return this.runtime.subscribe(listener);
  }
}
