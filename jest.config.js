/** @type {import('ts-jest').JestConfigWithTsJest} **/
export default {
  testEnvironment: 'node',
  transform: {
    '^.+.tsx?$': ['ts-jest', {}],
  },
  moduleNameMapper: {
    '^@gateway/control-schema$':
      '<rootDir>/control-plane/packages/schema/src/index.ts',
    '^@gateway/control-schema/(.*)$':
      '<rootDir>/control-plane/packages/schema/$1',
  },
  testTimeout: 30000, // Set default timeout to 30 seconds
};
