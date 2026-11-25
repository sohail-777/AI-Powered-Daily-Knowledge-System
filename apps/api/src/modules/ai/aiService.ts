import { createHash } from 'node:crypto';
import { AIOutputSchemas, resolveDuePhrase, type AIKind, type AIOutputDTO, type AIProvider, type AIRequest, type AICallOptions, type AIErrorCode } from '@dks/shared';
import { withTx, type Db } from '../../db/pool';
import { HttpError } from '../../http/errors';
import { ensureDailyNote } from '../nodes/nodesRepo';
import { ProviderError } from './providers/errors';

export class AIError extends HttpError {
  constructor(public readonly aiCode: AIErrorCode, status: number, message: string, public readonly jobId: string) {
    super(status, aiCode, message, { retryable: true, jobId });
  }
}

interface RunCtx {
  workspaceId: string;
  deviceId?: string | null;
  fault?: AICallOptions['fault'];
}

const hash = (parts: string[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex');

/**
 * Orchestrates one AI request. It NEVER writes to `nodes` / `node_tags`: it only produces a validated, stored suggestion
 * (ai_jobs + ai_outputs). Applying a suggestion is an explicit client action that goes through normal sync ops.
 *
 *   dedupe -> job(running) -> provider call with timeout -> Zod validation -> enrich -> ai_outputs + job(succeeded)
 *                                 failure paths: timeout | provider error | invalid output -> job status + HTTP error (Retry in UI)
 */
export class AIService {
  private inflight = new Map<string, Promise<AIOutputDTO>>();

  constructor(private readonly db: Db, private readonly provider: AIProvider, private readonly timeoutMs: number, private readonly allowFaults: boolean) {}

  get info() {
    return { provider: this.provider.name, model: this.provider.model ?? null, timeoutMs: this.timeoutMs };
  }

  run(kind: AIKind, req: AIRequest, ctx: RunCtx): Promise<AIOutputDTO> {
    const input = req.input.replace(/\r\n/g, '\n').trim();
    const inputHash = hash([kind, this.provider.name, this.provider.model ?? '', req.noteDate, input]);
    const fault = this.allowFaults ? ctx.fault : undefined;
    const key = `${ctx.workspaceId}:${inputHash}`;

    // Same input already running? Share that call instead of paying for it twice.
    if (!fault) {
      const running = this.inflight.get(key);
      if (running) return running;
    }
    const p = this.execute(kind, { ...req, input }, inputHash, { ...ctx, ...(fault ? { fault } : {}) }).finally(() => this.inflight.delete(key));
    if (!fault) this.inflight.set(key, p);
    return p;
  }

  private async execute(kind: AIKind, req: AIRequest, inputHash: string, ctx: RunCtx): Promise<AIOutputDTO> {
    // 1. De-duplicate: identical, already-successful request -> return the stored output (no provider call). Faults bypass the cache.
    if (!ctx.fault) {
      const hit = await this.db.query<Row>(
        `SELECT o.id, o.job_id, o.kind, o.note_date, o.output, o.created_at, o.applied_at, j.provider
           FROM ai_jobs j JOIN ai_outputs o ON o.job_id = j.id
          WHERE j.workspace_id = $1 AND j.input_hash = $2 AND j.status = 'succeeded' ORDER BY j.created_at DESC LIMIT 1`,
        [ctx.workspaceId, inputHash],
      );
      if (hit.rows[0]) return toDto(hit.rows[0], true);
    }

    // 2. Record the request (provenance starts here).
    const noteId = await withTx(this.db, async (tx) => (await ensureDailyNote(tx, ctx.workspaceId, req.noteDate)).id);
    const started = Date.now();
    const job = await this.db.query<{ id: string }>(
      `INSERT INTO ai_jobs (workspace_id, daily_note_id, note_date, source_node_id, kind, provider, model, input_text, input_hash, status, requested_by_device)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'running', $10) RETURNING id`,
      [ctx.workspaceId, noteId, req.noteDate, req.sourceNodeId ?? null, kind, this.provider.name, this.provider.model ?? null, req.input, inputHash, ctx.deviceId ?? null],
    );
    const jobId = job.rows[0]!.id;

    const fail = async (status: 'failed' | 'timeout' | 'invalid_output', code: AIErrorCode, http: number, message: string): Promise<never> => {
      await this.db.query('UPDATE ai_jobs SET status = $2, error_code = $3, error_message = $4, finished_at = now(), latency_ms = $5 WHERE id = $1', [jobId, status, code, message.slice(0, 500), Date.now() - started]);
      throw new AIError(code, http, message, jobId);
    };

    // 3. Call the provider with a hard timeout.
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    let raw: unknown;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new TimeoutSignal());
        }, this.timeoutMs);
      });
      const opts: AICallOptions = { signal: controller.signal, ...(ctx.fault ? { fault: ctx.fault } : {}) };
      const call = kind === 'summarize' ? this.provider.summarize(req.input, opts) : kind === 'extract' ? this.provider.extractStructuredData(req.input, opts) : this.provider.classify(req.input, opts);
      call.catch(() => undefined); // a late rejection after the timeout must not become an unhandled rejection
      raw = await Promise.race([call, timeout]);
    } catch (e) {
      if (e instanceof TimeoutSignal) return fail('timeout', 'AI_TIMEOUT', 504, `The AI provider did not answer within ${Math.round(this.timeoutMs / 1000)}s. Your notes are unchanged.`);
      const msg = e instanceof ProviderError ? e.message : 'The AI provider failed';
      return fail('failed', 'AI_PROVIDER_ERROR', 502, `${msg}. Your notes are unchanged.`);
    } finally {
      clearTimeout(timer);
    }

    // 4. Never trust raw model output: validate against the schema; reject (do not store) anything that does not fit.
    const wrapped = kind === 'summarize' ? { summary: raw } : kind === 'classify' ? { tags: raw } : raw;
    const parsed = AIOutputSchemas[kind].safeParse(wrapped);
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'output'}: ${i.message}`).join('; ');
      return fail('invalid_output', 'AI_INVALID_OUTPUT', 502, `The AI returned an answer in an unexpected format, so it was discarded (${issues}).`);
    }
    let output: unknown = parsed.data;
    if (kind === 'extract') output = enrichDueDates(parsed.data as Extraction, req.noteDate);

    // 5. Store the validated output next to (never inside) the user's notes.
    const stored = await withTx(this.db, async (tx) => {
      const o = await tx.query<Row>(
        `INSERT INTO ai_outputs (job_id, workspace_id, daily_note_id, note_date, kind, output) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, job_id, kind, note_date, output, created_at, applied_at, $7::text AS provider`,
        [jobId, ctx.workspaceId, noteId, req.noteDate, kind, JSON.stringify(output), this.provider.name],
      );
      await tx.query("UPDATE ai_jobs SET status = 'succeeded', finished_at = now(), latency_ms = $2 WHERE id = $1", [jobId, Date.now() - started]);
      return o.rows[0]!;
    });
    return toDto(stored, false);
  }

  /** Latest successful outputs for a page, so the review panel can show them again after a refresh. */
  async listForNote(workspaceId: string, noteDate: string): Promise<AIOutputDTO[]> {
    const r = await this.db.query<Row>(
      `SELECT DISTINCT ON (o.kind) o.id, o.job_id, o.kind, o.note_date, o.output, o.created_at, o.applied_at, j.provider
         FROM ai_outputs o JOIN ai_jobs j ON j.id = o.job_id
        WHERE o.workspace_id = $1 AND o.note_date = $2 ORDER BY o.kind, o.created_at DESC`,
      [workspaceId, noteDate],
    );
    return r.rows.map((x) => toDto(x, false));
  }
}

class TimeoutSignal extends Error {}

type Extraction = { tasks: Array<{ due: string | null; dueDate?: string | null }>; followUps: Array<{ due: string | null; dueDate?: string | null }> } & Record<string, unknown>;
function enrichDueDates(e: Extraction, noteDate: string): Extraction {
  const fill = <T extends { due: string | null }>(items: T[]) => items.map((i) => ({ ...i, dueDate: i.due ? resolveDuePhrase(i.due, noteDate) : null }));
  return { ...e, tasks: fill(e.tasks), followUps: fill(e.followUps) };
}

interface Row {
  id: string;
  job_id: string;
  kind: AIKind;
  note_date: string;
  output: unknown;
  created_at: Date;
  applied_at: Date | null;
  provider: string;
}
function toDto(r: Row, cached: boolean): AIOutputDTO {
  return { id: r.id, jobId: r.job_id, kind: r.kind, noteDate: r.note_date, provider: r.provider, output: r.output, cached, createdAt: r.created_at.toISOString(), appliedAt: r.applied_at ? r.applied_at.toISOString() : null };
}
