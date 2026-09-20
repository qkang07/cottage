import type {
  AgentRuntime,
  RunSnapshot,
  RunSummary,
  SessionSnapshot,
  RuntimeCommand,
  RuntimeCommandResult,
  RuntimeEndpoint,
  RuntimeEnvelope,
  RuntimeSubscriber,
  HostCapabilitySnapshot,
} from '@open-cottage/agent-runtime-core';

type WorkerRequest =
  | { id: string; method: 'dispatch'; command: RuntimeCommand }
  | { id: string; method: 'getSnapshot'; runId: string }
  | { id: string; method: 'eventsAfter'; runId: string; sequence: number }
  | { id: string; method: 'listSummaries' }
  | { id: string; method: 'listSessions' }
  | { id: string; method: 'getHostCapabilities' };

type WorkerResponse =
  | { kind: 'response'; id: string; value?: unknown; error?: string }
  | { kind: 'event'; event: RuntimeEnvelope };

export class WorkerRuntimeEndpoint implements RuntimeEndpoint {
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Set<RuntimeSubscriber>();

  constructor(private readonly worker: Worker) {
    worker.addEventListener('message', (message: MessageEvent<WorkerResponse>) => {
      if (message.data.kind === 'event') {
        for (const listener of this.listeners) listener(message.data.event);
        return;
      }
      const pending = this.pending.get(message.data.id);
      if (!pending) return;
      this.pending.delete(message.data.id);
      if (message.data.error) pending.reject(new Error(message.data.error));
      else pending.resolve(message.data.value);
    });
  }

  dispatch(command: RuntimeCommand): Promise<RuntimeCommandResult> {
    return this.call({ id: crypto.randomUUID(), method: 'dispatch', command });
  }
  getSnapshot(runId: string): Promise<RunSnapshot | null> {
    return this.call({ id: crypto.randomUUID(), method: 'getSnapshot', runId });
  }
  eventsAfter(runId: string, sequence: number): Promise<RuntimeEnvelope[]> {
    return this.call({ id: crypto.randomUUID(), method: 'eventsAfter', runId, sequence });
  }
  listSummaries(): Promise<RunSummary[]> {
    return this.call({ id: crypto.randomUUID(), method: 'listSummaries' });
  }
  listSessions(): Promise<SessionSnapshot[]> {
    return this.call({ id: crypto.randomUUID(), method: 'listSessions' });
  }
  getHostCapabilities(): Promise<HostCapabilitySnapshot> {
    return this.call({ id: crypto.randomUUID(), method: 'getHostCapabilities' });
  }
  subscribe(listener: RuntimeSubscriber): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private call<T>(request: WorkerRequest): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.set(request.id, { resolve: (value) => resolve(value as T), reject });
      this.worker.postMessage(request);
    });
  }
}

export function attachRuntimeWorker(
  runtime: AgentRuntime,
  scope: {
    addEventListener(type: 'message', listener: (message: MessageEvent<WorkerRequest>) => void): void;
    removeEventListener?(type: 'message', listener: (message: MessageEvent<WorkerRequest>) => void): void;
    postMessage(message: unknown): void;
  },
): () => void {
  const unsubscribe = runtime.subscribe((event) => {
    scope.postMessage({ kind: 'event', event } satisfies WorkerResponse);
  });
  const onMessage = (message: MessageEvent<WorkerRequest>) => {
    void (async () => {
      const request = message.data;
      let value: unknown;
      if (request.method === 'dispatch') value = await runtime.dispatch(request.command);
      else if (request.method === 'getSnapshot') value = await runtime.getSnapshot(request.runId);
      else if (request.method === 'eventsAfter') value = await runtime.eventsAfter(request.runId, request.sequence);
      else if (request.method === 'listSummaries') value = await runtime.listSummaries();
      else if (request.method === 'listSessions') value = await runtime.listSessions();
      else value = await runtime.getHostCapabilities();
      scope.postMessage({ kind: 'response', id: request.id, value } satisfies WorkerResponse);
    })().catch((error) => {
      scope.postMessage({
        kind: 'response',
        id: message.data.id,
        error: error instanceof Error ? error.message : String(error),
      } satisfies WorkerResponse);
    });
  };
  scope.addEventListener('message', onMessage);
  return () => {
    unsubscribe();
    scope.removeEventListener?.('message', onMessage);
  };
}
