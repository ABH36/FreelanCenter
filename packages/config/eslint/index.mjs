// Shared ESLint flat config for the whole monorepo.
// Rules here encode architecture guardrails from the SRS (Section 4.4 layering, SEC-04).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * Import-boundary helper. NOTE: in flat config a later block REPLACES an earlier
 * `no-restricted-imports` for the same file, it does not merge. So every block passes the
 * complete list of rules that apply to its files (see the pure-layer block below).
 */
const restrict = (...rules) => ({
  'no-restricted-imports': ['error', { patterns: rules.map(([group, message]) => ({ group, message })) }],
});

// ADR-007 rule 3 (Spike G G-4): only packages/jobs talks to Inngest; everything else uses its typed emitters.
const NO_INNGEST = [
  ['inngest', 'inngest/*'],
  'ADR-007: import job helpers from @platform/jobs; only packages/jobs imports the Inngest SDK.',
];

const NO_INNER_HTML = {
  selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
  message: 'SEC-04: dangerouslySetInnerHTML is forbidden. Render tenant content as data.',
};
// A job scope has workspace context without an actor; only the job handlers (and tests) may open one.
const NO_JOB_SCOPE = {
  selector: "MemberExpression[property.name='withJobTenant']",
  message:
    'withJobTenant is for background job handlers only (packages/workspaces/src/delivery.ts, notification-delivery.ts, host-cache.ts, outbox.ts).',
};
// No context at all; only the outbox sweep (app.outbox_pending()) and the nightly AI credit check (app.ai_reconcile(),
// P4 S2) may open one, and each calls nothing else in it.
const NO_SYSTEM_SCOPE = {
  selector: "MemberExpression[property.name='withSystem']",
  message:
    'withSystem is for the outbox sweep and the AI credit check only (packages/workspaces/src/outbox.ts, ai-reconcile.ts).',
};

const VISITOR_ONLY =
  'SRS 5.3 item 1: the visitor path uses only @platform/db/public (app_public), never the tenant client, services or jobs.';

// P1 S8: the app_admin client is reachable only from the admin service and the dashboard's admin runtime.
const ADMIN_DB = [
  ['@platform/db/admin'],
  'SEC-17: @platform/db/admin (app_admin) is imported only by packages/workspaces/src/admin.ts (and its tests) and apps/dashboard/lib/admin.ts.',
];

const NO_APPS = [
  ['**/apps/**', '@platform/dashboard', '@platform/sites'],
  'packages must not import from apps (SRS 4.4).',
];

export const platformConfig = tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/.next-acceptance/**',
      // Playwright output (HTML report with its bundled viewer, traces, screenshots): generated, not source.
      'tests/e2e/report/**',
      'tests/e2e/results/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/dist/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/generated/**',
      '**/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always'],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // SEC-04: tenant-supplied content is rendered as data, never as markup.
      'no-restricted-syntax': ['error', NO_INNER_HTML, NO_JOB_SCOPE, NO_SYSTEM_SCOPE],
    },
  },
  {
    // Layering: packages never depend on apps.
    files: ['packages/**/*.{ts,tsx}'],
    rules: restrict(NO_APPS, NO_INNGEST, ADMIN_DB),
  },
  {
    files: ['packages/jobs/**/*.{ts,tsx}'],
    rules: restrict(NO_APPS, ADMIN_DB),
  },
  {
    // The data layer itself, its tests and the admin service.
    files: [
      'packages/db/**/*.ts',
      'packages/workspaces/src/admin.ts',
      'packages/workspaces/src/admin.unit.test.ts',
      'packages/workspaces/test/**/*.ts',
    ],
    rules: restrict(NO_APPS, NO_INNGEST),
  },
  {
    // The job handlers may open a job scope.
    files: [
      'packages/workspaces/src/delivery.ts',
      'packages/workspaces/src/notification-delivery.ts',
      'packages/workspaces/src/host-cache.ts',
    ],
    rules: { 'no-restricted-syntax': ['error', NO_INNER_HTML, NO_SYSTEM_SCOPE] },
  },
  {
    // The nightly AI credit check: no context, never a job scope.
    files: ['packages/workspaces/src/ai-reconcile.ts'],
    rules: { 'no-restricted-syntax': ['error', NO_INNER_HTML, NO_JOB_SCOPE] },
  },
  {
    // The outbox (dispatch in a job scope, sweep with no context), the data layer and test suites.
    files: ['packages/workspaces/src/outbox.ts', 'packages/db/**/*.ts', '**/test/**/*.ts', 'tests/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', NO_INNER_HTML] },
  },
  {
    // Pure layers: schema, blocks and ui must stay free of I/O packages (and still may not import apps).
    files: [
      'packages/schema/**/*.{ts,tsx}',
      'packages/blocks/**/*.{ts,tsx}',
      'packages/ui/**/*.{ts,tsx}',
      'packages/templates/**/*.{ts,tsx}',
    ],
    rules: restrict(
      NO_APPS,
      [
        ['@platform/db', '@platform/jobs', '@platform/ai', '@platform/providers', '@prisma/*'],
        'schema/blocks/ui are pure layers: no database, jobs, AI or provider imports.',
      ],
      NO_INNGEST,
    ),
  },
  {
    // The two apps must never import each other (ADR-002: separate trust domains).
    files: ['apps/sites/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          // SRS 5.3 item 1 (P1 S7): the visitor path holds app_public only. `paths` matches the bare specifier, so
          // the `@platform/db/public` subpath stays allowed.
          paths: [{ name: '@platform/db', message: VISITOR_ONLY }],
          patterns: [
            {
              group: [
                '**/apps/dashboard/**',
                '**/../dashboard/**',
                '@platform/dashboard',
                '@platform/auth',
                '@platform/auth/*',
              ],
              message:
                'ADR-002: sites must not import dashboard code or dashboard auth (no shared sessions or cookies).',
            },
            {
              group: [
                '@platform/db/testing',
                '@platform/db/admin',
                '@platform/workspaces',
                '@platform/jobs',
                // P4 S1: the AI engine holds the Anthropic key, which never goes to the sites project.
                '@platform/ai',
                '@prisma/*',
              ],
              message: VISITOR_ONLY,
            },
            { group: NO_INNGEST[0], message: NO_INNGEST[1] },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/dashboard/**/*.{ts,tsx}'],
    rules: restrict(
      [
        ['**/apps/sites/**', '**/../sites/**', '@platform/sites'],
        'ADR-002: dashboard must not import sites code.',
      ],
      NO_INNGEST,
      ADMIN_DB,
    ),
  },
  {
    files: ['apps/dashboard/lib/admin.ts'],
    rules: restrict(
      [
        ['**/apps/sites/**', '**/../sites/**', '@platform/sites'],
        'ADR-002: dashboard must not import sites code.',
      ],
      NO_INNGEST,
    ),
  },
  {
    // Node scripts, configs and spikes may print to the console. They run on Node, so its globals are defined here
    // (P3 S0 finding S0-7). The list is written out instead of taking the `globals` package: no new dependency, and
    // a global a script starts to use is a visible, reviewed change.
    files: ['**/*.mjs', '**/*.js', 'scripts/**', 'spikes/**'],
    languageOptions: {
      globals: {
        Buffer: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        clearTimeout: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        performance: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
      },
    },
    rules: { 'no-console': 'off' },
  },
);
