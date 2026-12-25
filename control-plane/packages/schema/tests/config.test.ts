import { convertKeysToCamelCase, CONFIG_KEYS_TO_PRESERVE } from '../src/config';

describe('convertKeysToCamelCase', () => {
  it('converts snake_case keys recursively', () => {
    expect(
      convertKeysToCamelCase({ api_key: 'x', target_list: [{ max_tokens: 5 }] })
    ).toEqual({ apiKey: 'x', targetList: [{ maxTokens: 5 }] });
  });

  it('preserves specified keys verbatim', () => {
    const out = convertKeysToCamelCase(
      { override_params: { max_tokens: 5 } },
      CONFIG_KEYS_TO_PRESERVE
    );
    expect(out.overrideParams).toBeDefined();
    expect(out.overrideParams.max_tokens).toBe(5);
  });
});
