import globals from 'globals'
import tseslint from 'typescript-eslint'

/**
 * Share basic checks across the extension; types and unused bindings are handled by tsc.
 */
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-dev/**',
      '**/e2e-dist/**',
      '**/node_modules/**',
      'packages/extension/src/lib/wasm-pkg/**',
      '**/*.d.ts',
      'eslint.config.mjs'
    ]
  },
  {
    files: ['packages/extension/src/**/*.{js,jsx,ts,tsx}'],
    ignores: [
      'packages/extension/src/lib/fetch-utils.ts',
      'packages/extension/src/infrastructure/generated/**'
    ],
    languageOptions: {
      globals: { self: 'readonly', window: 'readonly' }
    },
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: [
            { name: 'fetch', message: 'Use the shared request helpers in src/lib/fetch-utils.ts.' },
            {
              name: 'XMLHttpRequest',
              message: 'Use the shared request helpers in src/lib/fetch-utils.ts.'
            }
          ],
          checkGlobalObject: true
        }
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'navigator',
          property: 'sendBeacon',
          message: 'Use the shared request helpers in src/lib/fetch-utils.ts.'
        }
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "MemberExpression[object.type='MemberExpression'][object.object.name=/^(globalThis|self|window)$/]:matches([object.property.name='navigator'], [object.property.value='navigator']):matches([property.name='sendBeacon'], [property.value='sendBeacon'])",
          message: 'Use the shared request helpers in src/lib/fetch-utils.ts.'
        }
      ]
    }
  },
  {
    files: ['packages/extension/src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true }
      }
    },
    rules: {
      'no-debugger': 'error',
      'no-var': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }]
    }
  },
  {
    files: [
      'packages/extension/src/lib/ledger/**/*.ts',
      'packages/extension/src/core/wallet/ledger-hardware-credential.ts',
      'packages/extension/src/core/keyring/protocol/ledger-signing.ts',
      'packages/extension/src/background/**/ledger-*.ts',
      'packages/extension/src/infrastructure/keyring/ledger-*.ts',
      'packages/extension/src/infrastructure/keyring/multichain/ledger-*.ts',
      'packages/extension/src/popup/services/ledger-*.ts',
      'packages/extension/src/popup/pages/hardware/Ledger*.tsx',
      'packages/extension/src/popup/pages/hardware/ledger-*.ts'
    ],
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'prefer-const': 'error'
    }
  },
  {
    files: ['packages/extension/src/store/{price,balance}/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: ['@/popup/**', '**/popup/**'] }]
    }
  },
  {
    files: ['packages/extension/src/services/clients/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@/services/swap',
            '@/services/swap/**',
            '@/services/shield',
            '@/services/shield/**',
            '**/services/swap/**',
            '**/services/shield/**',
            '**/swap/**',
            '**/shield/**',
            '@/popup/**',
            '**/popup/**'
          ]
        }
      ]
    }
  },
  {
    files: ['packages/extension/src/popup/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true }
      },
      globals: {
        ...globals.browser,
        chrome: 'readonly'
      }
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@/services/market/**',
            '@/services/balance/**',
            '**/services/market/**',
            '**/services/balance/**',
            '@/store/price/**',
            '@/store/balance/**',
            '@/services/clients',
            '@/services/clients/**',
            '**/services/clients/**',
            '@/services/swap/**/background/**',
            '@/services/shield/**/background/**'
          ]
        }
      ],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-undef': 'off'
    }
  },
  {
    files: [
      'packages/extension/src/services/swap/**/*.{ts,tsx}',
      'packages/extension/src/services/shield/**/*.{ts,tsx}'
    ],
    ignores: ['**/background/**', '**/popup/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/popup/**', '@/background/**', '**/background/**', '**/popup/**'],
              message: 'Shared swap and shield modules cannot depend on a popup or background runtime.'
            }
          ]
        }
      ]
    }
  },
  {
    files: [
      'packages/extension/src/services/swap/**/background/**/*.{ts,tsx}',
      'packages/extension/src/services/shield/**/background/**/*.{ts,tsx}'
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/popup/**', '**/popup/**', '@/background/**'],
              message: 'Feature background modules cannot depend on popup code or src/background.'
            },
            {
              regex: '^(\\.\\./){3,}background/',
              message: 'Feature background modules cannot depend on src/background.'
            }
          ]
        }
      ]
    }
  },
  {
    files: [
      'packages/extension/src/services/swap/**/popup/**/*.{ts,tsx}',
      'packages/extension/src/services/shield/**/popup/**/*.{ts,tsx}'
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/background/**', '**/background/**'],
              message: 'Feature popup modules cannot depend on background runtimes.'
            }
          ]
        }
      ]
    }
  }
)
