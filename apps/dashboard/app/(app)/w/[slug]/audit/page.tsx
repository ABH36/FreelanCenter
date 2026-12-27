import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { STATUS_LABEL, isProjectStatus } from '@platform/workspaces';
import { Panel } from '@/components/ui';
import { credits } from '@/lib/credits';
import { ist } from '@/lib/time';
import {
  auditService,
  currentWorkspace,
  projectService,
  requireUserId,
  templateService,
} from '@/lib/workspaces';

/** Readable names for the events people look for most; the raw name is shown under it. */
const ACTION_LABELS: Record<string, string> = {
  'workspace.created': 'Workspace created',
  'workspace.renamed': 'Workspace renamed',
  'member.invited': 'Member invited',
  'invitation.accepted': 'Invitation accepted',
  'invitation.revoked': 'Invitation revoked',
  'member.role_changed': 'Member role changed',
  'member.removed': 'Member removed',
  'project.created': 'Project created',
  'project.updated': 'Project updated',
  'project.transitioned': 'Project status changed',
  'project.status_changed': 'Project status changed',
  'template.preview_link.created': 'Preview link created',
  'template.preview_link.revoked': 'Preview link turned off',
  'audit.exported': 'Audit log exported',
  // P3 S8a: client review.
  'review.version_approved': 'Client approved a version',
  'review.comment_replied': 'Replied to a client comment',
  'review.comment_resolved': 'Client comment marked done',
  'review.comment_reopened': 'Client comment opened again',
  // P3 S8b.
  'workspace.client_approval_policy_changed': 'Client approval before Live changed',
  // P3 S10c.
  'site.brand_review_requested': 'Sent for review by the platform team',
  // P4 S2.
  'admin.ai_credits.added': 'AI credits added',
  'admin.ai_credits.viewed': 'AI credits viewed',
};

/** P3 S8c (DG-37 (j)): what changed, from the row's metadata, for the events whose label alone does not say. */
const detailOf = (action: string, metadata: unknown): string | null => {
  const m = (metadata ?? {}) as { from?: unknown; to?: unknown; required?: unknown; credits?: unknown };
  if (action === 'project.status_changed' || action === 'project.transitioned') {
    return isProjectStatus(m.from) && isProjectStatus(m.to)
      ? `${STATUS_LABEL[m.from]} → ${STATUS_LABEL[m.to]}`
      : null;
  }
  if (action === 'workspace.client_approval_policy_changed' && typeof m.required === 'boolean') {
    return m.required ? 'Switched on' : 'Switched off';
  }
  if (action === 'admin.ai_credits.added' && typeof m.credits === 'number') return credits(m.credits);
  return null;
};

/** Who acted, when no member name applies. */
const ACTOR_LABELS: Record<string, string> = {
  client: 'Client (review link)',
  system: 'System',
  platform_admin: 'Platform admin',
  job: 'Background job',
};
const actionLabel = (action: string) =>
  ACTION_LABELS[action] ?? action.replace(/[._]/g, ' ').replace(/^./, (c) => c.toUpperCase());

export const metadata: Metadata = { title: 'Audit log' };

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');
const inputClass = 'rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm';

/**
 * FR-AUD-01 viewer: owners only (`audit.view`, S5 decision D3). Filters are GET parameters validated by the
 * service; the export link carries the same filters and is itself audited.
 */
export default async function AuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Search>;
}) {
  const ws = await currentWorkspace((await params).slug);
  if (!ws.can['audit.view']) notFound();
  const userId = await requireUserId();
  const sp = await searchParams;
  const filters = { action: one(sp.action), result: one(sp.result), from: one(sp.from), to: one(sp.to) };
  const service = await auditService();
  const [{ items, nextCursor }, letters] = await Promise.all([
    service.listAuditLog(userId, ws.id, { ...filters, cursor: one(sp.cursor) }),
    service.listDeadLetters(userId, ws.id),
  ]);
  // Names for the targets on this page (acceptance run 3, C-15): templates, the prospect of a preview link, projects.
  // Looked up through the member's own services, so nothing outside the workspace can be named.
  const names = new Map<string, string>();
  const templates = await templateService();
  for (const t of await templates.catalog(userId, ws.id)) names.set(t.templateId, t.name);
  if (ws.can['templates.preview']) {
    for (const l of await templates.listPreviewLinks(userId, ws.id)) {
      names.set(l.id, `link for ${l.prospectName ?? 'a prospect'} (${l.templateName})`);
    }
  }
  const projectIds = [...new Set(items.map((r) => r.projectId).filter((id): id is string => Boolean(id)))];
  if (projectIds.length) {
    for (const [id, name] of await (await projectService()).projectNames(userId, ws.id, projectIds))
      names.set(id, name);
  }
  names.set(ws.id, ws.name);
  // P3 S7b extension check 2026-11-16: UUID v7 ids made in the same minute share their first characters, so two
  // versions both read "01a1e33a". A version is named by its number; any other unnamed id by its random tail.
  const targetLabel = (type: string | null, id: string | null, metadata: unknown) => {
    if (!id) return '';
    const m = (metadata ?? {}) as { number?: unknown; to_number?: unknown };
    const number = typeof m.to_number === 'number' ? m.to_number : m.number;
    if (type === 'site_version' && typeof number === 'number') return ` ${number}`;
    return ` ${names.get(id) ?? `…${id.slice(-8)}`}`;
  };
  /** Readable target kinds; a preview-link event names the link (and so the prospect) from its metadata. */
  const TYPE_LABEL: Record<string, string> = {
    template: 'Template',
    template_preview_link: 'Preview link',
    project: 'Project',
    workspace: 'Workspace',
    membership: 'Member',
    invitation: 'Invitation',
    site_version: 'Site version',
    staging_link: 'Review link',
    review_comment: 'Client comment',
  };
  const typeLabel = (type: string | null) => (type ? (TYPE_LABEL[type] ?? type.replace(/_/g, ' ')) : '—');
  const linkOf = (metadata: unknown) => {
    const id = (metadata as { linkId?: unknown } | null)?.linkId;
    return typeof id === 'string' && names.has(id) ? ` · ${names.get(id)}` : '';
  };
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
        <a
          href={`/w/${ws.slug}/audit/export${query ? `?${query}` : ''}`}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-slate-50"
        >
          Export CSV
        </a>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-2" aria-label="Filter the audit log">
        <input
          name="action"
          defaultValue={filters.action}
          placeholder="Action, e.g. project."
          aria-label="Action prefix"
          className={inputClass}
        />
        <select name="result" defaultValue={filters.result} aria-label="Result" className={inputClass}>
          <option value="">Any result</option>
          <option value="success">Success</option>
          <option value="denied">Denied</option>
          <option value="failure">Failure</option>
        </select>
        <label className="text-xs text-slate-600">
          From <input type="date" name="from" defaultValue={filters.from} className={inputClass} />
        </label>
        <label className="text-xs text-slate-600">
          To <input type="date" name="to" defaultValue={filters.to} className={inputClass} />
        </label>
        <button
          type="submit"
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-slate-50"
        >
          Apply
        </button>
      </form>

      <div className="overflow-x-auto rounded-[var(--radius-base)] border border-slate-200 bg-white">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">When</th>
              <th className="px-3 py-2 font-medium">Action</th>
              <th className="px-3 py-2 font-medium">Result</th>
              <th className="px-3 py-2 font-medium">Who</th>
              <th className="px-3 py-2 font-medium">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                  No entries match.
                </td>
              </tr>
            ) : (
              items.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2 whitespace-nowrap text-xs">{ist(r.createdAt)}</td>
                  <td className="px-3 py-2 text-xs">
                    <span className="font-medium">{actionLabel(r.action)}</span>
                    {detailOf(r.action, r.metadata) ? (
                      <span className="block text-slate-700">{detailOf(r.action, r.metadata)}</span>
                    ) : null}
                    <span className="block font-mono text-[11px] text-slate-500">{r.action}</span>
                  </td>
                  <td
                    className={`px-3 py-2 text-xs ${r.result === 'success' ? 'text-emerald-700' : 'text-red-700'}`}
                  >
                    {r.result}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {r.actorName ??
                      (r.actorId ? r.actorId.slice(0, 8) : (ACTOR_LABELS[r.actorType] ?? r.actorType))}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {r.projectId ? (
                      <Link href={`/w/${ws.slug}/projects/${r.projectId}`} className="hover:underline">
                        {typeLabel(r.targetType)}
                        {targetLabel(r.targetType, r.targetId, r.metadata)}
                        {linkOf(r.metadata)}
                      </Link>
                    ) : (
                      <span className="break-words">
                        {typeLabel(r.targetType)}
                        {targetLabel(r.targetType, r.targetId, r.metadata)}
                        {linkOf(r.metadata)}
                      </span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {nextCursor ? (
        <Link
          href={`?${new URLSearchParams({ ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), cursor: nextCursor }).toString()}`}
          className="text-sm font-medium text-[var(--color-primary)] hover:underline"
        >
          Older entries
        </Link>
      ) : null}

      <Panel
        title="Failed background jobs"
        description="E-mails and other jobs that failed after every retry."
      >
        {letters.length === 0 ? (
          <p className="text-sm text-slate-600">None.</p>
        ) : (
          <ul className="space-y-1 text-xs">
            {letters.map((l) => (
              <li key={l.id}>
                <span className="font-mono">{ist(l.createdAt)}</span> {l.functionId}{' '}
                {l.targetType ? `(${l.targetType})` : ''}: {l.error}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
