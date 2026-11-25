import type {
  AIOutputDTO, ApiErrorBody, PullResponse, PushRequest, PushResponse, SearchHit, SearchQuery, SyncOp,
} from '@dks/shared';

export class NetworkError extends Error {
  constructor(message = 'Network unavailable') {
    super(message);
    this.name = 'NetworkError';
  }
}

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
  get retryable(): boolean {
    return (this.details as { retryable?: boolean } | undefined)?.retryable === true;
  }
}

export interface SessionUser {
  userId: string;
  workspaceId: string;
  email: string;
  displayName: string;
}
export interface AIConfig {
  provider: string;
  model: string | null;
  timeoutMs: number;
  faultInjection: boolean;
}
export type AIFault = 'none' | 'error' | 'timeout' | 'invalid';

export interface RemoteApiOptions {
  baseUrl?: string;
  getToken: () => string | null;
  deviceId: () => Promise<string>;
  /** Lets the UI simulate being offline (demo toggle). While true every call fails exactly like a dropped network. */
  isForcedOffline?: () => boolean;
  fetchImpl?: typeof fetch;
  onUnauthorized?: () => void;
}

/** Thin typed HTTP client. The ONLY place that knows URLs. No AI keys are ever available here: the server owns them. */
export class RemoteApi {
  constructor(private readonly o: RemoteApiOptions) {}

  private async request<T>(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string>; timeoutMs?: number; auth?: boolean } = {}): Promise<T> {
    if (this.o.isForcedOffline?.()) throw new NetworkError('Simulated offline');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20_000);
    let res: Response;
    try {
      const token = this.o.getToken();
      res = await (this.o.fetchImpl ?? fetch)(`${this.o.baseUrl ?? ''}${path}`, {
        method,
        headers: {
          ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(opts.auth !== false && token ? { authorization: `Bearer ${token}` } : {}),
          ...opts.headers,
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        signal: ctrl.signal,
      });
    } catch {
      throw new NetworkError();
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 204) return undefined as T;
    const json = (await res.json().catch(() => null)) as (T & Partial<ApiErrorBody>) | null;
    if (!res.ok) {
      if (res.status === 401 && opts.auth !== false) this.o.onUnauthorized?.();
      const e = json?.error;
      throw new ApiError(res.status, e?.code ?? 'HTTP_ERROR', e?.message ?? `Request failed (${res.status})`, e?.details);
    }
    return json as T;
  }

  /* auth */
  login(email: string, password: string) {
    return this.request<{ token: string; user: SessionUser }>('POST', '/api/auth/login', { body: { email, password }, auth: false });
  }
  register(email: string, password: string, displayName: string) {
    return this.request<{ token: string; user: SessionUser }>('POST', '/api/auth/register', { body: { email, password, displayName }, auth: false });
  }

  /* sync */
  async push(ops: SyncOp[]): Promise<PushResponse> {
    const body: PushRequest = { deviceId: await this.o.deviceId(), deviceLabel: navigator.userAgent.slice(0, 60), ops };
    return this.request<PushResponse>('POST', '/api/sync/push', { body });
  }
  async pull(cursor: number, limit = 200): Promise<PullResponse> {
    const deviceId = await this.o.deviceId();
    return this.request<PullResponse>('GET', `/api/sync/pull?deviceId=${deviceId}&cursor=${cursor}&limit=${limit}`);
  }

  /* search */
  async search(q: Partial<SearchQuery>): Promise<SearchHit[]> {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
    return (await this.request<{ hits: SearchHit[] }>('GET', `/api/search?${p}`)).hits;
  }

  /* AI */
  aiConfig() {
    return this.request<AIConfig>('GET', '/api/ai/config');
  }
  async ai(kind: 'summarize' | 'extract' | 'tags', body: { noteDate: string; input: string; sourceNodeId?: string | null }, fault: AIFault = 'none'): Promise<AIOutputDTO> {
    const headers: Record<string, string> = { 'x-device-id': await this.o.deviceId() };
    if (fault !== 'none') headers['x-mock-fault'] = fault;
    // Client-side ceiling slightly above the server's provider timeout, so the server's AI_TIMEOUT answer arrives first.
    return (await this.request<{ output: AIOutputDTO }>('POST', `/api/ai/${kind}`, { body, headers, timeoutMs: 30_000 })).output;
  }
}
