'use client';
/**
 * P3 S7a: the Publish panel of the editor (FR-PUB-01, FR-PUB-02, FR-PUB-04; module 06; approved 2026-11-15).
 *
 *   - Where it goes: Staging (a review copy, shared by link) or Live (the public website). Editors publish to
 *     staging only; owners and admins also to live (decision 4). The server re-checks every call.
 *   - Checks: the same preflight the server runs on publish, for the chosen target. Blocking checks disable the
 *     button and say what to fix; warnings are listed and do not stop publishing.
 *   - Publishing first saves any change still waiting, then publishes exactly that revision with a fresh publish
 *     key (a retried request publishes once).
 *   - Review links: 14-day links to the current staging version, copied or turned off here.
 *   - The live address is shown with a note: it opens only once the sites domain exists (DG-11, DG-33).
 *   - P3 S8b (FR-PUB-06): with the workspace policy on, Live is offered only for content a client approved
 *     exactly; the button says why otherwise (the server and the database refuse it too, APPROVAL_REQUIRED).
 *   - P3 S10c (FR-ABU-02): a bank, payment or government brand holds Live until the platform team reviews it. The
 *     disabled Live button cannot ask for that, so owners and admins get "Send for review" under the checks.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrandReviewState, PreflightCheck } from '@platform/workspaces';
import {
  type ClientPublishingStatus,
  createStagingLinkAction,
  preflightAction,
  publishAction,
  publishingStatusAction,
  requestBrandReviewAction,
  revokeStagingLinkAction,
} from '@/app/actions/publishing';
import { type ClientFeedback, reviewFeedbackAction } from '@/app/actions/review';
import { formatIst } from '@platform/ui/time';

type Kind = 'staging' | 'live';

export interface PublishPanelProps {
  target: { workspaceId: string; projectId: string };
  /** Saves any pending change and returns the draft revision the editor now holds. */
  prepare: () => Promise<number>;
  canPublishStaging: boolean;
  canPublishLive: boolean;
  /** P3 S7b: the project's version history (compare, rollback, restore). */
  historyHref: string;
}

// P3 S9a (DG-39 (c)): the product clock (12-hour IST), whatever the browser's time zone.
const when = (iso: string) => formatIst(iso);

function VersionLine({ label, v }: { label: string; v: ClientPublishingStatus['live'] }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
      <dt className="font-medium">{label}</dt>
      <dd className="text-slate-700" data-testid={`publish-${label.toLowerCase()}`}>
        {v
          ? `Version ${v.number ?? '?'} · ${when(v.publishedAt)}${v.publishedByName ? ` · ${v.publishedByName}` : ''}`
          : 'Not published yet'}
      </dd>
    </div>
  );
}

function CheckList({ checks }: { checks: PreflightCheck[] }) {
  if (checks.length === 0) return <p className="text-sm text-emerald-800">All checks passed.</p>;
  return (
    <ul className="space-y-2" aria-label="Checks">
      {checks.map((c, i) => (
        <li
          key={`${c.rule}-${i}`}
          className={`rounded-md border px-3 py-2 text-sm ${
            c.level === 'blocking'
              ? 'border-red-200 bg-red-50 text-red-900'
              : 'border-amber-200 bg-amber-50 text-amber-900'
          }`}
        >
          <span className="font-semibold">{c.level === 'blocking' ? 'Must fix: ' : 'Check: '}</span>
          {c.where ? <span className="font-medium">{c.where}. </span> : null}
          {c.message}
        </li>
      ))}
    </ul>
  );
}

export function PublishPanel({
  target,
  prepare,
  canPublishStaging,
  canPublishLive,
  historyHref,
}: PublishPanelProps) {
  const [status, setStatus] = useState<ClientPublishingStatus | null>(null);
  const [kind, setKind] = useState<Kind>('staging');
  const [loaded, setChecks] = useState<{
    kind: Kind;
    ok: boolean;
    checks: PreflightCheck[];
    brandReview: BrandReviewState;
  } | null>(null);
  /**
   * DG-47 (production check 2026-12-25): the checks belong to the destination they were made for. Right after a
   * switch the other destination's list is not shown under the new heading; "Checking…" shows and publishing stays
   * disabled until the chosen destination's checks arrive.
   */
  const checks = loaded?.kind === kind ? loaded : null;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [copied, setCopied] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<ClientFeedback['approvals']>([]);
  const stagingApproval = status?.staging
    ? approvals.find((a) => a.siteVersionId === status.staging?.id)
    : undefined;

  /**
   * DG-46: the checks are drawn from the latest request only (an answer for the other destination that arrives late
   * is dropped), and a request that fails (connection, server error) says so with "Try again" instead of leaving
   * "Checking…" on screen for good.
   */
  const latest = useRef(0);
  const [checksFailed, setChecksFailed] = useState(false);
  const refresh = useCallback(
    async (forKind: Kind) => {
      const call = ++latest.current;
      setChecksFailed(false);
      try {
        await prepare();
        // P3 S8a: the approvals say whether the client approved what is on staging now.
        const [s, p, f] = await Promise.all([
          publishingStatusAction(target),
          preflightAction({ ...target, kind: forKind }),
          reviewFeedbackAction(target),
        ]);
        if (call !== latest.current) return;
        if (s.ok) setStatus(s.value);
        else setProblem(s.error);
        if (f.ok) setApprovals(f.value.approvals);
        if (p.ok)
          setChecks({
            kind: forKind,
            ok: p.value.ok,
            checks: p.value.checks,
            brandReview: p.value.brandReview,
          });
        else setProblem(p.error);
      } catch {
        if (call === latest.current) setChecksFailed(true);
      }
    },
    [target, prepare],
  );

  useEffect(() => {
    void refresh(kind);
  }, [refresh, kind]);

  const [confirming, setConfirming] = useState<string | null>(null);
  const allowed = kind === 'live' ? canPublishLive : canPublishStaging;
  const needsApproval =
    kind === 'live' && status?.approval.required === true && !status.approval.draftApproved;
  const blockedReason = !allowed
    ? kind === 'live'
      ? 'Only owners and admins can publish to Live.'
      : 'Only owners, admins and editors can publish.'
    : needsApproval
      ? 'This workspace needs the client to approve this exact content before it goes live. Publish it to Staging, send a review link and wait for the approval. Any change after the approval needs a new one.'
      : !checks
        ? checksFailed
          ? 'The checks could not be loaded (see above).'
          : 'Checking the site…'
        : !checks.ok && checks.checks.every((c) => c.level !== 'blocking' || c.rule === 'brand-name')
          ? 'Live publishing waits for the review by the platform team (see the check above).'
          : !checks.ok
            ? `Fix the ${checks.checks.filter((c) => c.level === 'blocking').length === 1 ? 'item' : 'items'} marked "Must fix" above to publish to ${kind === 'live' ? 'Live' : 'Staging'}.`
            : null;

  // P3 S10c: the brand-name check holds Live and no review was asked for yet.
  const canAskReview =
    kind === 'live' &&
    canPublishLive &&
    checks?.brandReview === 'none' &&
    checks.checks.some((c) => c.rule === 'brand-name' && c.level === 'blocking');

  const askReview = async () => {
    setBusy(true);
    setProblem('');
    setMessage('');
    const result = await requestBrandReviewAction(target);
    setBusy(false);
    if (!result.ok) setProblem(result.error);
    else
      setMessage(
        'Sent to the platform team for review. Live publishing opens once they clear it; the checks above show where it stands.',
      );
    await refresh(kind);
  };

  const publish = async () => {
    setBusy(true);
    setProblem('');
    setMessage('');
    const revision = await prepare();
    const result = await publishAction({
      ...target,
      kind,
      expectedRevision: revision,
      publishKey: crypto.randomUUID(),
      ...(note.trim() ? { note: note.trim() } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setProblem(
        result.code === 'PREFLIGHT_BLOCKED'
          ? 'Fix the problems marked "Must fix" first.'
          : result.code === 'DRAFT_CONFLICT'
            ? 'The site changed while you were publishing. Check it and publish again.'
            : result.code === 'APPROVAL_REQUIRED'
              ? 'The client has not approved this exact content yet, so it cannot go live.'
              : result.error,
      );
      await refresh(kind);
      return;
    }
    setNote('');
    setMessage(
      `Published version ${result.value.number ?? ''} to ${kind === 'live' ? 'Live' : 'Staging'}${
        result.value.warnings
          ? ` with ${result.value.warnings} check${result.value.warnings > 1 ? 's' : ''} to look at`
          : ''
      }.`,
    );
    await refresh(kind);
  };

  const createLink = async () => {
    setBusy(true);
    setProblem('');
    const result = await createStagingLinkAction(target);
    setBusy(false);
    if (!result.ok) return setProblem(result.error);
    setMessage('Review link created. Copy it and send it to your client.');
    await refresh(kind);
  };

  const revoke = async (linkId: string) => {
    setBusy(true);
    const result = await revokeStagingLinkAction({ workspaceId: target.workspaceId, linkId });
    setBusy(false);
    if (!result.ok) return setProblem(result.error);
    setMessage('The review link was turned off.');
    await refresh(kind);
  };

  const copy = async (url: string, id: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(id);
    } catch {
      setCopied(null);
    }
  };

  const host = status?.hosts[0];
  const local = host?.endsWith('.localhost');

  return (
    <div className="space-y-5">
      <dl className="space-y-1 rounded-md border border-slate-200 p-3">
        <VersionLine label="Live" v={status?.live ?? null} />
        <VersionLine label="Staging" v={status?.staging ?? null} />
        {status?.staging ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <dt className="font-medium">Client approval</dt>
            <dd className="text-slate-700" data-testid="publish-approval">
              {stagingApproval
                ? `Approved by ${stagingApproval.approverName} · ${when(stagingApproval.approvedAt)} · version ${status.staging.number ?? '?'}${status.approval.stagingCoversDraft === false ? '. The draft has changed since, so this approval does not cover it.' : ''}`
                : 'Not approved yet'}
            </dd>
          </div>
        ) : null}
        {/* P3 S9a (DG-39 (c)): say plainly whether Live has approved content, once any approval exists. */}
        {status?.live && status.approval.latest && status.approval.liveApproved !== null ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <dt className="font-medium">Live content</dt>
            <dd className="text-slate-700" data-testid="publish-live-approval">
              {status.approval.liveApproved
                ? // DG-48: the approval is of the content, so a later version with the same content is covered.
                  `Version ${status.live.number ?? '?'} on Live has the content the client approved`
                : `Version ${status.live.number ?? '?'} went live without the client’s approval`}
            </dd>
          </div>
        ) : null}
        {status?.approval.required ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <dt className="font-medium">Before Live</dt>
            <dd className="text-slate-700" data-testid="publish-approval-gate">
              {status.approval.draftApproved
                ? 'The client approved this content. It can go live.'
                : 'Needs the client’s approval of this content'}
            </dd>
          </div>
        ) : null}
        {host ? (
          <div className="pt-1 text-xs text-slate-700">
            Live address:{' '}
            {local ? (
              <a className="underline" href={`http://${host}:3001`} target="_blank" rel="noreferrer">
                {host}
              </a>
            ) : (
              <span className="font-mono">{host}</span>
            )}
            {local ? null : (
              <span className="block" data-testid="domain-note">
                The live address will work once the sites domain is set up.
              </span>
            )}
          </div>
        ) : null}
      </dl>
      <p className="-mt-3 text-xs">
        <a href={historyHref} className="underline">
          Version history: compare versions or put an earlier one back on Live
        </a>
      </p>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Publish to</legend>
        <div className="flex flex-wrap gap-2">
          {(['staging', 'live'] as const).map((k) => (
            <label
              key={k}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 text-sm has-[:checked]:border-slate-900 has-[:checked]:bg-slate-900 has-[:checked]:text-white"
            >
              <input
                type="radio"
                name="publish-kind"
                value={k}
                checked={kind === k}
                onChange={() => setKind(k)}
                className="sr-only"
              />
              {k === 'staging' ? 'Staging (review copy)' : 'Live (public website)'}
            </label>
          ))}
        </div>
      </fieldset>

      <section aria-labelledby="checks-title" className="space-y-2">
        <h3 id="checks-title" className="text-sm font-semibold">
          Checks before publishing to {kind === 'live' ? 'Live' : 'Staging'}
        </h3>
        {checksFailed ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-800">
            <span>The checks could not be loaded. Check your connection and try again.</span>
            <button
              type="button"
              onClick={() => void refresh(kind)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-900 hover:bg-slate-50"
            >
              Try again
            </button>
          </div>
        ) : null}
        {checks ? (
          <CheckList checks={checks.checks} />
        ) : checksFailed ? null : (
          <p className="text-sm text-slate-600">Checking…</p>
        )}
        {canAskReview ? (
          <button
            type="button"
            onClick={() => void askReview()}
            disabled={busy}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
          >
            Send for review
          </button>
        ) : null}
      </section>

      <div className="space-y-2">
        <label className="block text-sm font-medium" htmlFor="publish-note">
          Note for the history (optional)
        </label>
        <input
          id="publish-note"
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
          placeholder="For example: new prices for December"
          className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
        />
        <button
          type="button"
          onClick={() => void publish()}
          disabled={!allowed || busy || !checks || !checks.ok || needsApproval}
          className="rounded-md bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {busy ? 'Publishing…' : kind === 'live' ? 'Publish to Live' : 'Publish to Staging'}
        </button>
        {/* Extension check 2026-11-16: a greyed-out button must say why. */}
        {!busy && blockedReason ? (
          <p className="text-sm text-slate-700" data-testid="publish-blocked-reason">
            {blockedReason}
          </p>
        ) : null}
      </div>

      {message ? (
        <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          {message}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {problem}
        </p>
      ) : null}

      <section aria-labelledby="links-title" className="space-y-2 border-t border-slate-200 pt-4">
        <h3 id="links-title" className="text-sm font-semibold">
          Review links
        </h3>
        <p className="text-sm text-slate-700">
          Send your client a link to the staging version. It needs no account, lasts 14 days, is hidden from
          search engines, and always shows the latest staging version. Your client can comment on each section
          and approve the version there; you see it under Client feedback.
        </p>
        {status && !status.stagingLinksConfigured ? (
          <p className="text-sm text-slate-700">Review links are not set up in this environment yet.</p>
        ) : (
          <>
            <ul className="space-y-2">
              {(status?.stagingLinks ?? []).map((l) => (
                <li key={l.id} className="space-y-1 rounded-md border border-slate-200 p-2 text-sm">
                  <div className="text-xs text-slate-700">
                    Until {when(l.expiresAt)}
                    {l.createdByName ? ` · made by ${l.createdByName}` : ''}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void copy(l.url, l.id)}
                      className="rounded-md border border-slate-300 px-2 py-1 hover:bg-slate-50"
                    >
                      {copied === l.id ? 'Copied' : 'Copy link'}
                    </button>
                    <a
                      href={l.url}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-md border border-slate-300 px-2 py-1 hover:bg-slate-50"
                    >
                      Open
                    </a>
                    {/* Extension check 2026-11-16: turning a link off is final, so it asks once more. */}
                    {canPublishStaging && confirming !== l.id ? (
                      <button
                        type="button"
                        onClick={() => setConfirming(l.id)}
                        disabled={busy}
                        className="rounded-md border border-red-200 px-2 py-1 text-red-800 hover:bg-red-50"
                      >
                        Turn off
                      </button>
                    ) : null}
                  </div>
                  {canPublishStaging && confirming === l.id ? (
                    <div
                      role="group"
                      aria-label="Confirm turning off"
                      className="flex flex-wrap items-center gap-2 rounded-md bg-red-50 p-2 text-sm text-red-900"
                    >
                      <span>Anyone using this link will lose access. This cannot be undone.</span>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirming(null);
                          void revoke(l.id);
                        }}
                        disabled={busy}
                        className="rounded-md bg-red-700 px-2 py-1 font-medium text-white hover:bg-red-800"
                      >
                        Turn off for good
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirming(null)}
                        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-800 hover:bg-slate-50"
                      >
                        Keep the link
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            {canPublishStaging ? (
              <button
                type="button"
                onClick={() => void createLink()}
                disabled={busy || !status?.staging}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
              >
                Create review link
              </button>
            ) : null}
            {status && !status.staging ? (
              <p className="text-xs text-slate-700">Publish to Staging first; the link shows that version.</p>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
