export const INVALIDATION_CHANNEL = 'config:invalidate';

export const CONFIG_KEYS_TO_PRESERVE: string[] = [
  'override_params',
  'params',
  'checks',
  'vertex_service_account_json',
  'vertexServiceAccountJson',
  'conditions',
  'input_guardrails',
  'output_guardrails',
  'default_input_guardrails',
  'default_output_guardrails',
  'integrationModelDetails',
  'integrationDetails',
  'virtualKeyDetails',
  'cb_config',
];

function toCamelCase(snakeCase: string): string {
  return snakeCase.replace(/(_\w)/g, (match) => match[1].toUpperCase());
}

export function convertKeysToCamelCase(
  obj: Record<string, any>,
  parentKeysToPreserve: string[] = []
): Record<string, any> {
  if (typeof obj !== 'object' || obj === null) {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) =>
      convertKeysToCamelCase(item, parentKeysToPreserve)
    );
  }

  return Object.keys(obj).reduce((result: any, key: string) => {
    const value = obj[key];
    const camelCaseKey = toCamelCase(key);
    const isParentKeyToPreserve = parentKeysToPreserve.includes(key);
    if (typeof value === 'object' && value !== null && !isParentKeyToPreserve) {
      result[camelCaseKey] = convertKeysToCamelCase(
        value,
        parentKeysToPreserve
      );
    } else {
      result[camelCaseKey] = value;
    }
    return result;
  }, {});
}

export interface ConfigEnvelope {
  version: 1;
  workspaceId: string;
  configId: string | null;
  configVersion: number | null;
  etag: string;
  config: Record<string, any>;
  enforcements: Record<string, any>;
  policies: { rateLimits: any[]; usageLimits: any[] };
  apiKey?: { id: string; workspaceId: string; scopes: string[] };
}
