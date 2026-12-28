import type { Metadata } from 'next';
import { Fragment } from 'react';
import { AI_MAX_CAP_USD } from '@platform/workspaces';
import { setAiSettingsAction } from '@/app/actions/admin';
import { ActionForm, SmallButton } from '@/components/action-form';
import { Alert, Field, Panel } from '@/components/ui';
import { adminService, requireAdmin } from '@/lib/admin';
import { credits } from '@/lib/credits';
import { withRequestContext } from '@/lib/workspaces';
import { type Search, one, when } from '../admin-ui';
import { AiCost, usd } from './usage';

export const metadata: Metadata = { title: 'AI · Admin' };

/** A model without a pause, resting until a time, or waiting for the test request that ends or repeats the pause. */
function modelState(m: { trips: number; failures: number; openUntil: Date | null }): string {
  if (m.openUntil && m.openUntil > new Date())
    return `Resting until ${when(m.openUntil)} UTC after ${m.failures} failures`;
  if (m.trips > 0) return 'Next request is a test';
  return m.failures > 0 ? `Working, ${m.failures} recent failures` : 'Working';
}

const CAP_NOTICE = {
  ok: null,
  half: "More than half of this month's cap is spent.",
  high: "More than 80% of this month's cap is spent. At the cap, new AI requests stop until the next month.",
  full: "This month's cap is spent. New AI requests wait for the next month or a higher cap.",
};

/** P4 S2 (FR-AI-04): the platform's AI switch and monthly spending cap; P4 S7: usage and cost. Months follow India time. */
export default async function AdminAiPage({ searchParams }: { searchParams: Promise<Search> }) {
  const principal = await requireAdmin();
  const service = await adminService();
  const sp = await searchParams;
  const [s, activity, usage] = await Promise.all([
    service.aiSettings(principal),
    service.aiActivity(principal),
    // In a request context, so the audit row of the workspace list carries its correlation id.
    withRequestContext(() => service.aiUsage(principal, { month: one(sp.month), page: one(sp.page) })),
  ]);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">AI</h1>
      <Alert tone={s.cap.level === 'half' ? 'info' : 'error'}>{CAP_NOTICE[s.cap.level]}</Alert>
      <Panel title="This month">
        <dl className="grid gap-2 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-slate-500">AI is</dt>
          <dd
            data-testid="ai-switch"
            className={s.enabled ? 'font-medium text-emerald-700' : 'font-medium text-slate-900'}
          >
            {s.enabled ? 'On' : 'Off'}
          </dd>
          <dt className="text-slate-500">Spent</dt>
          <dd>
            {usd(s.spentUsd)} of {usd(s.monthlyCapUsd)} ({s.cap.percent}%)
          </dd>
          <dt className="text-slate-500">Held by running requests</dt>
          <dd>{usd(s.reservedUsd)}</dd>
          <dt className="text-slate-500">Each workspace gets</dt>
          <dd>{credits(s.monthlyGrantCredits)} a month</dd>
          <dt className="text-slate-500">Last change</dt>
          <dd>{when(s.updatedAt)} UTC</dd>
        </dl>
      </Panel>
      <Panel
        title="Now"
        description="Requests wait when all places are taken. After repeated provider failures a model rests, then one test request decides."
      >
        <dl className="grid gap-2 text-sm sm:grid-cols-[12rem_1fr]" data-testid="ai-activity">
          <dt className="text-slate-500">Running</dt>
          <dd>
            {activity.reduce((sum, m) => sum + m.running, 0)} of {activity[0]?.maxRunning ?? 0} places
          </dd>
          <dt className="text-slate-500">Waiting</dt>
          <dd>{activity[0]?.waiting ?? 0}</dd>
          {activity.map((m) => (
            <Fragment key={m.modelId}>
              <dt className="text-slate-500">{m.modelId}</dt>
              <dd className={m.trips > 0 ? 'font-medium text-red-700' : undefined}>{modelState(m)}</dd>
            </Fragment>
          ))}
        </dl>
      </Panel>
      <AiCost usage={usage} />
      <Panel
        title="Change"
        description="Off stops every new AI request at once; a running one still finishes. At the cap, new requests wait for the next month."
      >
        <ActionForm action={setAiSettingsAction} hidden={{}} className="flex max-w-md flex-col gap-3">
          <label className="block text-sm font-medium">
            AI
            {/* The key: without it the list goes back to the old value after saving. */}
            <select
              key={s.enabled ? 'on' : 'off'}
              name="enabled"
              defaultValue={s.enabled ? 'on' : 'off'}
              className="mt-1 block w-full rounded-[var(--radius-base)] border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="off">Off</option>
              <option value="on">On</option>
            </select>
          </label>
          <Field
            id="monthlyCapUsd"
            label="Monthly cap in US dollars"
            type="number"
            min={0}
            max={AI_MAX_CAP_USD}
            step={1}
            defaultValue={s.monthlyCapUsd}
            required
          />
          <Field id="reason" label="Reason" required minLength={3} maxLength={500} />
          <div>
            <SmallButton variant="primary">Save</SmallButton>
          </div>
        </ActionForm>
      </Panel>
    </div>
  );
}
