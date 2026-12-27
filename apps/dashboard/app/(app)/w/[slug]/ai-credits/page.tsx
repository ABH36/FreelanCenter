import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Alert, Panel } from '@/components/ui';
import { credits } from '@/lib/credits';
import { istMinute } from '@/lib/time';
import { aiService, currentWorkspace, requireUserId } from '@/lib/workspaces';

export const metadata: Metadata = { title: 'AI credits' };

const STATUS = {
  reserved: 'Running',
  succeeded: 'Done',
  failed: 'Failed, not charged',
  expired: 'Interrupted, not charged',
} as const;

/** P4 S2 (FR-AI-04): what the workspace has left, what it used and what was added. Everyone who may use AI sees it. */
export default async function AiCreditsPage({ params }: { params: Promise<{ slug: string }> }) {
  const ws = await currentWorkspace((await params).slug);
  if (!ws.can['ai.use']) notFound();
  const view = await (await aiService()).credits(await requireUserId(), ws.id);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">AI credits</h1>
        <p className="mt-1 text-sm text-slate-600">
          AI requests use credits. Each request shows its cost here once it is done; a request that fails
          costs nothing.
        </p>
      </div>
      {view.enabled ? null : (
        <Alert tone="info">AI is not available yet. Your credits are ready for it.</Alert>
      )}

      <Panel title="Available now">
        <p className="text-3xl font-semibold" data-testid="ai-credits-available">
          {credits(view.monthly + view.topup)}
        </p>
        <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-slate-500">This month</dt>
          <dd>
            {view.monthly.toLocaleString('en-IN', { maximumFractionDigits: 1 })} of{' '}
            {credits(view.monthlyGrant)}. Unused ones end with the month; new ones come on the 1st.
          </dd>
          <dt className="text-slate-500">Extra credits</dt>
          <dd>{credits(view.topup)}. They stay until you use them, after the monthly ones.</dd>
          {view.held > 0 ? (
            <>
              <dt className="text-slate-500">Held by running requests</dt>
              <dd>{credits(view.held)}. What a request does not use comes back.</dd>
            </>
          ) : null}
        </dl>
      </Panel>

      <Panel title="Requests" description="The last 20 AI requests in this workspace.">
        {view.requests.length === 0 ? (
          <p className="text-sm text-slate-600">No AI requests yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {view.requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span>
                  <Link
                    href={`/w/${ws.slug}/projects/${r.projectId}`}
                    className="font-medium hover:underline"
                  >
                    {r.projectName}
                  </Link>
                  <span className="block text-xs text-slate-600">
                    {istMinute(r.createdAt)} · {r.memberName ?? 'Former member'} · {STATUS[r.status]}
                  </span>
                </span>
                <span>{credits(r.credits)}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Credits added">
        {view.added.length === 0 ? (
          <p className="text-sm text-slate-600">
            Nothing yet. The monthly credits are listed here after the first request of a month.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm" data-testid="ai-credits-added">
            {view.added.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span>
                  {a.kind === 'grant' ? 'Monthly credits' : 'Extra credits'}
                  <span className="block text-xs text-slate-600">{istMinute(a.createdAt)}</span>
                </span>
                <span>+{credits(a.credits)}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
