import { POWERED_BY } from '../../globals';
import { ProviderAPIConfig } from '../types';

const CoreWeaveAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.inference.wandb.ai/v1',
  headers: ({ c, providerOptions }) => {
    const project =
      providerOptions.openaiProject ??
      c.req.header(`x-${POWERED_BY}-openai-project`);
    return {
      Authorization: `Bearer ${providerOptions.apiKey}`,
      ...(project && { 'OpenAI-Project': project }),
    };
  },
  getEndpoint: ({ fn }) => (fn === 'chatComplete' ? '/chat/completions' : ''),
};

export default CoreWeaveAPIConfig;
