import type { Metadata } from 'next';
import Link from 'next/link';
import { ABUSE_REPORT_SLA_HOURS, WorkspaceError } from '@platform/workspaces';
import { Alert } from '@/components/ui';
import { adminService, requireAdmin } from '@/lib/admin';
import { withRequestContext } from '@/lib/workspaces';
import { type Search, nextPage, one, when } from '../admin-ui';
import { ResolveForm } from './resolve-form';

export const metadata: Metadata = { title: 'Abuse reports · Admin' };

const TABS = [
  { status: 'open', label: 'Open' },
  { status: 'actioned', label: 'Actioned' },
  { status: 'dismissed', label: 'Dismissed' },
  { status: 'all', label: 'All' },
] as const;

const CATEGORY: Record<string, string> = {
  phishing: 'Phishing',
  scam: 'Scam or fraud',
  malware: 'Malware',
  copyright: 'Copyright or trademark',
  other: 'Other',
};

/**
 * P3 S10a (FR-ABU-01): the abuse report queue, newest first. Open reports older than the review target
 * (ABUSE_REPORT_SLA_HOURS) are marked. Taking a site offline is the workspace's suspend control; the report is then
 * closed as "actioned" with a reason. Every listing and decision is audited in the database.
 */
export default async function AdminAbusePage({ searchParams }: { searchParams: Promise<Search> }) {
  const principal = await requireAdmin();
  const sp = await searchParams;
  const status = TABS.some((t) => t.status === one(sp.status)) ? one(sp.status) : 'open';
  const service = await adminService();
  let result: Awaited<ReturnType<typeof service.listAbuseReports>> | null = null;
  let error: string | null = null;
  try {
    result = await withRequestContext(() =>
      service.listAbuseReports(principal, { status, cursor: one(sp.cursor) }),
    );
  } catch (e) {
    if (!(e instanceof WorkspaceError)) throw e;
    error = e.message;
  }
  const now = Date.now();
  const overdue = (createdAt: Date) => now - createdAt.getTime() > ABUSE_REPORT_SLA_HOURS * 3_600_000;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Abuse reports</h1>
        <p className="mt-1 text-sm text-slate-600">
          Reports from the &quot;Report abuse&quot; link on hosted sites. Review target:{' '}
          {ABUSE_REPORT_SLA_HOURS} hours. To take a site offline, suspend its workspace, then close the report
          as actioned.
        </p>
      </div>
      <nav aria-label="Report status" className="flex flex-wrap gap-1 text-sm">
        {TABS.map((t) => (
          <Link
            key={t.status}
            href={`/admin/abuse?status=${t.status}`}
            aria-current={t.status === status ? 'page' : undefined}
            className={`rounded-md px-3 py-1.5 ${t.status === status ? 'bg-slate-900 text-white' : 'hover:bg-slate-100'}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <Alert>{error}</Alert>
      {result ? (
        result.items.length === 0 ? (
          <p className="rounded-[var(--radius-base)] border border-slate-200 bg-white px-4 py-6 text-center text-sm text-slate-500">
            No reports here.
          </p>
        ) : (
          <ul className="space-y-3">
            {result.items.map((r) => {
              const late = r.status === 'open' && overdue(r.createdAt);
              return (
                <li
                  key={r.id}
                  data-testid="abuse-report"
                  className={`rounded-[var(--radius-base)] border bg-white p-4 ${late ? 'border-red-300' : 'border-slate-200'}`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <p className="font-medium">
                      {CATEGORY[r.category] ?? r.category}
                      <span className="ml-2 font-mono text-xs text-slate-600">
                        {r.hostname}
                        {r.pagePath !== '/' ? r.pagePath : ''}
                      </span>
                    </p>
                    <p className="text-xs whitespace-nowrap text-slate-600">
                      {when(r.createdAt)} UTC
                      {late ? (
                        <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 font-medium text-red-800">
                          Past {ABUSE_REPORT_SLA_HOURS} h
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <p className="mt-2 text-sm whitespace-pre-wrap text-slate-800">{r.details}</p>
                  <p className="mt-2 text-xs text-slate-600">
                    {r.workspaceId ? (
                      <Link
                        href={`/admin/workspaces/${r.workspaceId}`}
                        className="font-medium hover:underline"
                      >
                        Workspace {r.workspaceSlug ?? r.workspaceId}
                      </Link>
                    ) : (
                      'Host not served by the platform any more'
                    )}
                    {' · '}
                    {r.source === 'system' ? 'Automatic check' : 'Visitor report'}
                    {r.reporterEmailMasked ? ` · reporter ${r.reporterEmailMasked}` : ''}
                  </p>
                  {r.status === 'open' ? (
                    <div className="mt-3 max-w-md">
                      <ResolveForm reportId={r.id} />
                    </div>
                  ) : (
                    <p className="mt-3 text-xs text-slate-700">
                      <span className="font-medium">
                        {r.status === 'actioned' ? 'Actioned' : 'Dismissed'}
                      </span>{' '}
                      {when(r.resolvedAt)} UTC: {r.resolutionNote}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )
      ) : null}
      {result?.nextCursor ? (
        <Link
          href={nextPage({ status }, result.nextCursor)}
          className="text-sm font-medium text-[var(--color-primary)] hover:underline"
        >
          Older reports
        </Link>
      ) : null}
    </div>
  );
}
