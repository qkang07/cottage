import type {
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

export interface HttpRuntimeEndpointOptions {
  baseUrl: string;
  token?: string;
}

export class HttpRuntimeEndpoint implements RuntimeEndpoint {
  private readonly listeners = new Set<RuntimeSubscriber>();
  private source?: EventSource;

  constructor(private readonly options: HttpRuntimeEndpointOptions) {}

  dispatch(command: RuntimeCommand): Promise<RuntimeCommandResult> {
    return this.request('/runtime/commands', {
      method: 'POST',
      body: JSON.stringify(command),
      headers: { 'content-type': 'application/json' },
    });
  }

  async getSnapshot(runId: string): Promise<RunSnapshot | null> {
    const response = await this.fetch(`/runtime/runs/${encodeURIComponent(runId)}`);
    if (response.status === 404) return null;
    return this.readResponse<RunSnapshot>(response);
  }

  eventsAfter(runId: string, sequence: number): Promise<RuntimeEnvelope[]> {
    return this.request(`/runtime/runs/${encodeURIComponent(runId)}/events?after=${sequence}`);
  }

  listSummaries(): Promise<RunSummary[]> {
    return this.request('/runtime/runs');
  }

  listSessions(): Promise<SessionSnapshot[]> {
    return this.request('/runtime/sessions');
  }

  getHostCapabilities(): Promise<HostCapabilitySnapshot> {
    return this.request('/runtime/capabilities');
  }

  subscribe(listener: RuntimeSubscriber): () => void {
    this.listeners.add(listener);
    this.ensureEventSource();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.source?.close();
        this.source = undefined;
      }
    };
  }

  private ensureEventSource(): void {
    if (this.source || typeof EventSource === 'undefined') return;
    const url = new URL('/runtime/events', this.options.baseUrl);
    if (this.options.token) url.searchParams.set('token', this.options.token);
    this.source = new EventSource(url);
    this.source.onmessage = (message) => {
      const envelope = JSON.parse(message.data) as RuntimeEnvelope;
      for (const listener of this.listeners) listener(envelope);
    };
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    return this.readResponse<T>(await this.fetch(path, init));
  }

  private fetch(path: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    if (this.options.token) headers.set('authorization', `Bearer ${this.options.token}`);
    return fetch(new URL(path, this.options.baseUrl), { ...init, headers });
  }

  private async readResponse<T>(response: Response): Promise<T> {
    const value = await response.json();
    if (!response.ok) throw new Error(value?.error ?? `Runtime endpoint failed (${response.status})`);
    return value as T;
  }
}
