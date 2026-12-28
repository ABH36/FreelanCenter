/**
 * Mutation check: proves the isolation suite is not vacuous (SEC-02). Each mutation re-introduces one class of
 * isolation bug as `migrator` on the LOCAL Docker database, runs the suite, requires the named test(s) to fail,
 * and always reverts the mutation. Exit code 1 when a mutation survives or could not be tested, when the suite is not
 * green before and after (every test ran and passed, DG-58: ./report.ts), or when a revert fails.
 *
 *   pnpm --filter @platform/isolation-tests test:mutation
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { LOCAL_DATABASE_URLS, isLocalHost } from '../../../packages/db/src/env.ts';
import { type SuiteRun, type VitestJson, judge, notGreen, readRun } from './report.ts';

interface Mutation {
  name: string;
  apply: string;
  revert: string;
  /** Substrings of the full test names that must fail. */
  mustFail: string[];
}

const MUTATIONS: Mutation[] = [
  {
    name: 'new tenant table without a row factory',
    apply: 'CREATE TABLE app.mutation_probe (id uuid PRIMARY KEY, workspace_id uuid NOT NULL)',
    revert: 'DROP TABLE app.mutation_probe',
    mustFail: ['every relation with a workspace_id column has a row factory'],
  },
  {
    name: 'permissive SELECT policy (cross-tenant read)',
    apply: 'CREATE POLICY mutation ON app.projects FOR SELECT TO app_user USING (true)',
    revert: 'DROP POLICY mutation ON app.projects',
    mustFail: [
      'app.projects SELECT: B row is invisible',
      'IDOR: Prisma model operations by id, workspace A against workspace B projects',
    ],
  },
  {
    name: 'permissive UPDATE policy (blind cross-tenant write)',
    apply: 'CREATE POLICY mutation ON app.projects FOR UPDATE TO app_user USING (true) WITH CHECK (true)',
    revert: 'DROP POLICY mutation ON app.projects',
    mustFail: ['app.projects UPDATE:'],
  },
  {
    name: 'permissive DELETE policy (blind cross-tenant delete)',
    apply: 'CREATE POLICY mutation ON app.notifications FOR DELETE TO app_user USING (true)',
    revert: 'DROP POLICY mutation ON app.notifications',
    mustFail: ['app.notifications DELETE:'],
  },
  {
    name: 'tenant key made updatable',
    apply: 'GRANT UPDATE (workspace_id) ON app.domains TO app_user',
    revert: 'REVOKE UPDATE (workspace_id) ON app.domains FROM app_user',
    mustFail: ['declared UPDATE / DELETE expectations match app_user grants'],
  },
  {
    name: 'FORCE row-level security removed',
    apply: 'ALTER TABLE app.invitations NO FORCE ROW LEVEL SECURITY',
    revert: 'ALTER TABLE app.invitations FORCE ROW LEVEL SECURITY',
    mustFail: ['ENABLE and FORCE row-level security'],
  },
  {
    name: 'composite foreign key replaced by a plain one',
    apply: `ALTER TABLE app.domains DROP CONSTRAINT domains_workspace_id_project_id_fkey;
            ALTER TABLE app.domains ADD CONSTRAINT domains_workspace_id_project_id_fkey
              FOREIGN KEY (project_id) REFERENCES app.projects (id) ON DELETE RESTRICT ON UPDATE CASCADE`,
    revert: `ALTER TABLE app.domains DROP CONSTRAINT domains_workspace_id_project_id_fkey;
             ALTER TABLE app.domains ADD CONSTRAINT domains_workspace_id_project_id_fkey
               FOREIGN KEY (workspace_id, project_id) REFERENCES app.projects (workspace_id, id)
               ON DELETE RESTRICT ON UPDATE CASCADE`,
    mustFail: ['composite on workspace_id'],
  },
  // P1 S7: the visitor role. Its only capability is app.resolve_host; a table grant or a second function is a leak.
  {
    name: 'visitor role granted a tenant table',
    apply: 'GRANT SELECT (hostname, workspace_id) ON app.domains TO app_public',
    revert: 'REVOKE SELECT (hostname, workspace_id) ON app.domains FROM app_public',
    mustFail: ['app_public can read or write no product relation'],
  },
  {
    name: 'visitor role granted a second definer function',
    // Only the owner can change a function's ACL, and svc_definer owns the definers (migrator holds SET on it).
    apply:
      'SET ROLE svc_definer; GRANT EXECUTE ON FUNCTION app.allocate_platform_subdomain(uuid, text) TO app_public; RESET ROLE',
    revert:
      'SET ROLE svc_definer; REVOKE EXECUTE ON FUNCTION app.allocate_platform_subdomain(uuid, text) FROM app_public; RESET ROLE',
    mustFail: [
      'app_public executes exactly the host resolver, the two read-only catalogue functions and the two preview-link functions',
    ],
  },
  // P2 S5b: platform templates are written only by the operator functions; a tenant policy or grant that lets a
  // tenant create one is a catalogue-poisoning hole (every site could be started from it).
  {
    name: 'tenant policy allows platform templates',
    apply: 'CREATE POLICY mutation ON app.templates FOR INSERT TO app_user WITH CHECK (true)',
    revert: 'DROP POLICY mutation ON app.templates',
    mustFail: ['platform and marketplace templates, and templates without an owner, are refused'],
  },
  {
    name: 'tenant role granted an operator template function',
    apply:
      'SET ROLE svc_definer; GRANT EXECUTE ON FUNCTION app.operator_archive_builtin_template(text, text) TO app_user; RESET ROLE',
    revert:
      'SET ROLE svc_definer; REVOKE EXECUTE ON FUNCTION app.operator_archive_builtin_template(text, text) FROM app_user; RESET ROLE',
    mustFail: ['no application role can execute the functions that write platform templates'],
  },
  // P4 S2: AI credits. A tenant that can read another's ledger, or write its own, breaks the money rules.
  {
    name: 'permissive SELECT policy on the credit ledger',
    apply: 'CREATE POLICY mutation ON app.ai_credit_ledger FOR SELECT TO app_user USING (true)',
    revert: 'DROP POLICY mutation ON app.ai_credit_ledger',
    mustFail: ['app.ai_credit_ledger SELECT: B row is invisible'],
  },
  {
    name: 'tenant role may write the credit ledger',
    apply: `GRANT INSERT ON app.ai_credit_ledger TO app_user;
            CREATE POLICY mutation ON app.ai_credit_ledger FOR INSERT TO app_user WITH CHECK (true)`,
    revert: `DROP POLICY mutation ON app.ai_credit_ledger;
             REVOKE INSERT ON app.ai_credit_ledger FROM app_user`,
    mustFail: ['app_user holds no INSERT on the tables that only functions write'],
  },
  // P1 S8: the admin role. A tenant role executing a console function, or the console without its step-up check.
  {
    name: 'tenant role granted an admin console function',
    apply:
      'SET ROLE svc_definer; GRANT EXECUTE ON FUNCTION app.admin_list_users(uuid, uuid, text, uuid, integer, text) TO app_user; RESET ROLE',
    revert:
      'SET ROLE svc_definer; REVOKE EXECUTE ON FUNCTION app.admin_list_users(uuid, uuid, text, uuid, integer, text) FROM app_user; RESET ROLE',
    mustFail: ['app_user, app_auth and app_public execute no admin console function'],
  },
  {
    name: 'admin console step-up check removed',
    // Replacing a function needs CREATE on the schema for its owner during the statement (as in the migrations).
    apply: `GRANT CREATE ON SCHEMA app TO svc_definer; SET ROLE svc_definer;
            CREATE OR REPLACE FUNCTION app.admin_require(p_user_id uuid, p_session_id uuid) RETURNS void
            LANGUAGE plpgsql STABLE SET search_path = '' AS $fn$
            BEGIN
              IF NOT app.admin_session_valid(p_user_id, p_session_id) THEN
                RAISE EXCEPTION 'not an active platform admin with MFA on a live session' USING ERRCODE = '42501';
              END IF;
            END
            $fn$;
            RESET ROLE; REVOKE CREATE ON SCHEMA app FROM svc_definer`,
    revert: `GRANT CREATE ON SCHEMA app TO svc_definer; SET ROLE svc_definer;
             CREATE OR REPLACE FUNCTION app.admin_require(p_user_id uuid, p_session_id uuid) RETURNS void
             LANGUAGE plpgsql STABLE SET search_path = '' AS $fn$
             BEGIN
               IF NOT app.admin_session_valid(p_user_id, p_session_id) THEN
                 RAISE EXCEPTION 'not an active platform admin with MFA on a live session' USING ERRCODE = '42501';
               END IF;
               IF app.admin_step_up_until(p_user_id, p_session_id) IS NULL THEN
                 RAISE EXCEPTION 'admin step-up required' USING ERRCODE = '42501';
               END IF;
             END
             $fn$;
             RESET ROLE; REVOKE CREATE ON SCHEMA app FROM svc_definer`,
    mustFail: ['an admin without a step-up of this session is refused by every console function'],
  },
];

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
// The JSON reporter configured in vitest.config.ts.
const REPORT = fileURLToPath(new URL('../results/isolation-report.json', import.meta.url));

function runSuite(): SuiteRun {
  rmSync(REPORT, { force: true });
  // One command string: no arguments to escape, and Windows needs a shell to find pnpm.cmd.
  spawnSync('pnpm exec vitest run', {
    cwd: PACKAGE_DIR,
    stdio: 'ignore',
    shell: true,
  });
  if (!existsSync(REPORT)) throw new Error('vitest wrote no report');
  return readRun(JSON.parse(readFileSync(REPORT, 'utf8')) as VitestJson);
}

const say = (line: string) => process.stdout.write(`${line}\n`);

async function main(): Promise<number> {
  if (!isLocalHost(LOCAL_DATABASE_URLS.migrator))
    throw new Error('mutation check runs on the local stack only');
  const migrator = new pg.Client({ connectionString: LOCAL_DATABASE_URLS.migrator });
  await migrator.connect();
  let killed = 0;
  try {
    const baseline = runSuite();
    const problems = notGreen(baseline);
    if (problems.length > 0) {
      say(`baseline is not green, fix it first:\n  ${problems.join('\n  ')}`);
      return 1;
    }
    say(`baseline: suite green (${baseline.ran} tests ran)`);
    for (const m of MUTATIONS) {
      await migrator.query(m.apply);
      let run: SuiteRun;
      try {
        run = runSuite();
      } finally {
        await migrator.query(m.revert);
      }
      const { verdict, missed } = judge(m.mustFail, run, baseline.ran);
      if (verdict === 'KILLED') killed += 1;
      say(`${verdict.padEnd(10)}  ${m.name}  (${run.failed.length} failing)`);
      for (const name of run.failed) say(`            - ${name}`);
      for (const needle of missed) say(`            expected a failure matching: ${needle}`);
      for (const reason of run.incomplete) say(`            did not run: ${reason}`);
    }
    const after = notGreen(runSuite(), baseline.ran);
    if (after.length > 0) {
      say(`suite not green after reverting:\n  ${after.join('\n  ')}`);
      return 1;
    }
    say(`after revert: suite green\n${killed}/${MUTATIONS.length} mutations killed`);
    return killed === MUTATIONS.length ? 0 : 1;
  } finally {
    await migrator.end();
  }
}

process.exitCode = await main();
