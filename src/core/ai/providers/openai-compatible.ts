import { BaseOpenAICompatibleProvider } from './base-openai';
import type { AIProviderConfig } from '../types';

export class OpenAICompatibleProvider extends BaseOpenAICompatibleProvider {
  constructor(config: AIProviderConfig) {
    const caps =
      config.providerType === 'chatgpt_api'
        ? ([
            'text_generation',
            'structured_json',
            'tool_calling',
            'vision',
            'reasoning',
            'streaming',
          ] as const)
        : (['text_generation', 'structured_json', 'tool_calling', 'streaming'] as const);
    super(config.providerType, config, [...caps]);
  }
}
