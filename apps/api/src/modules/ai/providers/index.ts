import type { AIProvider } from '@dks/shared';
import type { Config } from '../../../config';
import { MockProvider } from './mock';
import { OpenAICompatibleProvider } from './openaiCompatible';

export function createProvider(cfg: Config['ai']): AIProvider {
  if (cfg.provider === 'openai') return new OpenAICompatibleProvider({ apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, model: cfg.model });
  return new MockProvider();
}
