import Providers from '../providers';
import testVariables from './resources/testVariables';
import { executeChatCompletionEndpointTests } from './routeSpecificTestFunctions.ts/chatCompletion';

let hasProviderTests = false;

for (const provider in testVariables) {
  const variables = testVariables[provider];
  const config = Providers[provider];

  if (!variables.apiKey) {
    console.log(`Skipping ${provider} as API key is not provided`);
    continue;
  }

  if (config.chatComplete) {
    hasProviderTests = true;
    describe(`${provider} /chat/completions endpoint tests:`, () =>
      executeChatCompletionEndpointTests(provider, variables));
  }
}

if (!hasProviderTests) {
  test.skip('provider endpoint tests skipped: no provider API keys configured', () => {});
}
