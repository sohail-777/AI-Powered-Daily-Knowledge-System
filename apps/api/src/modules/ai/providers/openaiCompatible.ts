import type { AICallOptions, AIProvider, StructuredExtraction } from '@dks/shared';
import { TAG_CATEGORIES } from '@dks/shared';
import { ProviderError } from './errors';

/**
 * Works with any OpenAI-compatible /chat/completions endpoint (OpenAI, Azure OpenAI gateway, Ollama, vLLM, LiteLLM...).
 * The key is read from server env only. The model's raw JSON is returned as-is: validation is the AIService's job,
 * so a model that ignores the schema is REJECTED, never trusted.
 */
export class OpenAICompatibleProvider implements AIProvider {
  readonly name = 'openai-compatible';
  constructor(private readonly cfg: { apiKey: string; baseUrl: string; model: string }) {}
  get model() {
    return this.cfg.model;
  }

  private async chat(system: string, user: string, json: boolean, signal?: AbortSignal): Promise<string> {
    let res: Response;
    try {
      res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({
          model: this.cfg.model,
          temperature: 0,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      if (signal?.aborted) throw new ProviderError('Request aborted');
      throw new ProviderError(`Network error calling provider: ${(e as Error).message}`);
    }
    if (!res.ok) throw new ProviderError(`Provider returned HTTP ${res.status}`, res.status);
    const body = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: string } }> } | null;
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new ProviderError('Provider response had no message content');
    return content;
  }

  private parse(text: string): unknown {
    try {
      return JSON.parse(text);
    } catch {
      throw new ProviderError('Provider did not return valid JSON');
    }
  }

  async summarize(input: string, opts?: AICallOptions): Promise<string> {
    return (await this.chat('Summarise the user\'s daily note in at most 4 sentences. Use only information in the note. Reply with plain text only.', input, false, opts?.signal)).trim();
  }

  async extractStructuredData(input: string, opts?: AICallOptions): Promise<StructuredExtraction> {
    const system = `Extract structured data from the user's note. Reply with JSON only, exactly this shape and no other keys:
{"tasks":[{"title":string,"owner":string|null,"due":string|null}],"decisions":[{"text":string}],"followUps":[{"text":string,"owner":string|null,"due":string|null}]}
"due" is the phrase used in the note (e.g. "Friday"). Use null when unknown. Do not invent items.`;
    return this.parse(await this.chat(system, input, true, opts?.signal)) as StructuredExtraction;
  }

  async classify(input: string, opts?: AICallOptions): Promise<string[]> {
    const system = `Classify the user's note. Reply with JSON only: {"tags": [...]} where tags is a list of at most 3 values chosen ONLY from: ${TAG_CATEGORIES.join(', ')}.`;
    const out = this.parse(await this.chat(system, input, true, opts?.signal)) as { tags?: unknown };
    return out.tags as string[];
  }
}
