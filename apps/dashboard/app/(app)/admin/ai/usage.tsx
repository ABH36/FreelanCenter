import Link from 'next/link';
import { aiMonths, type AdminService } from '@platform/workspaces';
import { FigureTable, MonthNav, count, taskLabel } from '@/components/usage';
import { Panel } from '@/components/ui';
import { credits } from '@/lib/credits';
import { when } from '../admin-ui';

const FAILURE_LABEL: Record<string, string> = {
  'invalid-request': 'Request not accepted by our checks',
  'site-too-large': 'Site too large for one request',
  'cost-limit': 'Would cost more than one request may',
  refused: 'The model refused',
  'invalid-answer': 'Answer still invalid after repair',
  'answer-too-long': 'Answer too long',
  timeout: 'Took too long',
  cancelled: 'Cancelled by the member',
  'rate-limited': 'Provider limit reached',
  'provider-unavailable': 'Provider not available',
  'provider-rejected': 'Provider refused our key or balance',
  'request-rejected': 'Provider refused the request',
  interrupted: 'Interrupted, never finished',
};

/** Costs of single requests are fractions of a cent: small amounts keep four decimals. */
export function usd(amount: number): string {
  const size = Math.abs(amount);
  const text = size.toFixed(size > 0 && size < 1 ? 4 : 2);
  return `${amount < 0 ? '-' : ''}$${text}`;
}

const Empty = ({ children }: { children: string }) => <p className="text-sm text-slate-600">{children}</p>;

/** P4 S7 (FR-AI-11, FR-ADM-04): where the platform's AI money went in one month. */
export function AiCost({ usage }: { usage: Awaited<ReturnType<AdminService['aiUsage']>> }) {
  const s = usage.summary;
  const pageHref = (page: number) => `/admin/ai?month=${usage.month}&page=${page}#ai-workspaces`;
  return (
    <>
      <section aria-labelledby="ai-usage" className="space-y-3">
        <h2 id="ai-usage" className="text-lg font-semibold">
          Usage and cost
        </h2>
        <MonthNav months={aiMonths()} current={usage.month} path="/admin/ai" />
      </section>

      <Panel
        title="Credits and cost"
        description="Credits are counted at their fixed worth of $0.01 each. This is not profit: monthly credits are given away, and payments come with billing."
      >
        <dl className="grid gap-2 text-sm sm:grid-cols-[14rem_1fr]" data-testid="ai-cost">
          <dt className="text-slate-500">Requests</dt>
          <dd>
            {count(s.requests)}, {count(s.failed)} failed
            {s.running > 0 ? `, ${count(s.running)} running` : ''}
          </dd>
          <dt className="text-slate-500">Credits used</dt>
          <dd>
            {credits(s.credits)}, worth {usd(s.creditsUsd)}
          </dd>
          <dt className="text-slate-500">Provider cost</dt>
          <dd>
            {usd(s.costUsd)}
            {s.unconfirmedUsd > 0
              ? `, of which ${usd(s.unconfirmedUsd)} is assumed (no answer came back)`
              : ''}
          </dd>
          <dt className="text-slate-500">Credits minus cost</dt>
          <dd className={s.creditsMinusCostUsd < 0 ? 'font-medium text-red-700' : 'font-medium'}>
            {usd(s.creditsMinusCostUsd)}
          </dd>
        </dl>
      </Panel>

      <Panel
        title="Failed requests"
        description={`Workspaces do not pay for these. They cost us ${usd(s.failedCostUsd)} in this month.`}
      >
        {s.failures.length === 0 ? (
          <Empty>No failed requests in this month.</Empty>
        ) : (
          <FigureTable
            label="Failed requests by reason"
            head={['Reason', 'Requests', 'Cost']}
            rows={s.failures.map((f) => ({
              key: f.code,
              cells: [FAILURE_LABEL[f.code] ?? f.code, count(f.requests), usd(f.costUsd)],
            }))}
          />
        )}
      </Panel>

      <Panel title="Models and tasks">
        {s.models.length === 0 ? (
          <Empty>No AI requests in this month.</Empty>
        ) : (
          <FigureTable
            label="AI cost by model and task"
            head={['Task', 'Requests', 'Input tokens', 'Output tokens', 'Credits', 'Cost']}
            rows={s.models.map((m) => ({
              key: `${m.modelId} ${m.task}`,
              cells: [
                <>
                  {taskLabel(m.task)}
                  <span className="block font-mono text-xs text-slate-600">{m.modelId}</span>
                </>,
                count(m.requests),
                count(m.inputTokens),
                count(m.outputTokens),
                credits(m.credits),
                usd(m.costUsd),
              ],
            }))}
          />
        )}
      </Panel>

      <div id="ai-workspaces">
        <Panel title="Workspaces" description="Highest cost first.">
          {usage.workspaces.length === 0 ? (
            <Empty>{usage.page > 1 ? 'No more workspaces.' : 'No workspace used AI in this month.'}</Empty>
          ) : (
            <FigureTable
              label="AI cost by workspace"
              head={['Workspace', 'Requests', 'Failed', 'Credits', 'Cost']}
              rows={usage.workspaces.map((w) => ({
                key: w.id,
                cells: [
                  <>
                    <Link href={`/admin/workspaces/${w.id}`} className="font-medium hover:underline">
                      {w.name}
                    </Link>
                    <span className="block font-mono text-xs text-slate-600">{w.slug}</span>
                  </>,
                  count(w.requests),
                  count(w.failed),
                  credits(w.credits),
                  usd(w.costUsd),
                ],
              }))}
            />
          )}
          {usage.page > 1 || usage.nextPage ? (
            <p className="mt-3 flex gap-4 text-sm font-medium">
              {usage.page > 1 ? (
                <Link href={pageHref(usage.page - 1)} className="text-[var(--color-primary)] hover:underline">
                  Higher cost
                </Link>
              ) : null}
              {usage.nextPage ? (
                <Link href={pageHref(usage.nextPage)} className="text-[var(--color-primary)] hover:underline">
                  Lower cost
                </Link>
              ) : null}
            </p>
          ) : null}
        </Panel>
      </div>

      <Panel
        title="Background jobs that failed"
        description="The last 7 days, after all retries. Jobs that belong to no workspace appear only in the logs."
      >
        {usage.jobFailures.length === 0 ? (
          <Empty>None.</Empty>
        ) : (
          <FigureTable
            label="Failed background jobs"
            head={['Job', 'Failures', 'Last failure (UTC)']}
            rows={usage.jobFailures.map((j) => ({
              key: j.functionId,
              cells: [
                <span className="font-mono text-xs">{j.functionId}</span>,
                count(j.failures),
                when(j.lastAt),
              ],
            }))}
          />
        )}
      </Panel>
    </>
  );
}
