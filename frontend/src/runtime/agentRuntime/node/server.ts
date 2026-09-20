import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentRuntime, RuntimeCommand, RuntimeEnvelope } from '@open-cottage/agent-runtime-core';

export interface RuntimeHttpServerOptions {
  host?: string;
  port?: number;
  token?: string;
  allowedOrigin?: string;
}

export class RuntimeHttpServer {
  private readonly clients = new Set<ServerResponse>();
  private readonly server = createServer((request, response) => {
    void this.route(request, response);
  });
  private readonly unsubscribe: () => void;

  constructor(private readonly runtime: AgentRuntime, private readonly options: RuntimeHttpServerOptions = {}) {
    this.unsubscribe = runtime.subscribe((event) => this.broadcast(event));
  }

  async listen(): Promise<{ host: string; port: number }> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.options.port ?? 0, this.options.host ?? '127.0.0.1', () => resolve());
    });
    const address = this.server.address() as AddressInfo;
    return { host: address.address, port: address.port };
  }

  async close(): Promise<void> {
    this.unsubscribe();
    for (const client of this.clients) client.end();
    await new Promise<void>((resolve, reject) => this.server.close((error) => error ? reject(error) : resolve()));
  }

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      this.applyCors(response);
      if (request.method === 'OPTIONS') {
        response.writeHead(204);
        response.end();
        return;
      }
      if (!this.authorized(request)) return this.json(response, 401, { error: 'unauthorized' });
      const url = new URL(request.url ?? '/', 'http://runtime.local');
      if (request.method === 'POST' && url.pathname === '/runtime/commands') {
        return this.json(response, 200, await this.runtime.dispatch(await this.readJson<RuntimeCommand>(request)));
      }
      if (request.method === 'GET' && url.pathname === '/runtime/runs') {
        return this.json(response, 200, await this.runtime.listSummaries());
      }
      if (request.method === 'GET' && url.pathname === '/runtime/sessions') {
        return this.json(response, 200, await this.runtime.listSessions());
      }
      if (request.method === 'GET' && url.pathname === '/runtime/capabilities') {
        return this.json(response, 200, await this.runtime.getHostCapabilities());
      }
      if (request.method === 'GET' && url.pathname === '/runtime/events') {
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        response.write(': connected\n\n');
        this.clients.add(response);
        request.once('close', () => this.clients.delete(response));
        return;
      }
      const match = /^\/runtime\/runs\/([^/]+)(?:\/events)?$/.exec(url.pathname);
      if (request.method === 'GET' && match) {
        const runId = decodeURIComponent(match[1]!);
        if (url.pathname.endsWith('/events')) {
          return this.json(response, 200, await this.runtime.eventsAfter(runId, Number(url.searchParams.get('after') ?? 0)));
        }
        const snapshot = await this.runtime.getSnapshot(runId);
        return this.json(response, snapshot ? 200 : 404, snapshot ?? { error: 'run_not_found' });
      }
      this.json(response, 404, { error: 'not_found' });
    } catch (error) {
      this.json(response, 409, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private authorized(request: IncomingMessage): boolean {
    if (!this.options.token) return true;
    if (request.headers.authorization === `Bearer ${this.options.token}`) return true;
    const url = new URL(request.url ?? '/', 'http://runtime.local');
    return url.searchParams.get('token') === this.options.token;
  }

  private async readJson<T>(request: IncomingMessage): Promise<T> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of request) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
  }

  private json(response: ServerResponse, status: number, value: unknown): void {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(value));
  }

  private applyCors(response: ServerResponse): void {
    if (!this.options.allowedOrigin) return;
    response.setHeader('access-control-allow-origin', this.options.allowedOrigin);
    response.setHeader('access-control-allow-headers', 'authorization, content-type');
    response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  }

  private broadcast(event: RuntimeEnvelope): void {
    const message = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) client.write(message);
  }
}
