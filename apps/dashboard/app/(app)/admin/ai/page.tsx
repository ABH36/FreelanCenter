import type { Metadata } from 'next';
import { AI_MAX_CAP_USD } from '@platform/workspaces';
import { setAiSettingsAction } from '@/app/actions/admin';
import { ActionForm, SmallButton } from '@/components/action-form';
import { Field, Panel } from '@/components/ui';
import { adminService, requireAdmin } from '@/lib/admin';
import { credits } from '@/lib/credits';
import { when } from '../admin-ui';

export const metadata: Metadata = { title: 'AI · Admin' };

const usd = (amount: number) => `$${amount.toFixed(2)}`;

/** P4 S2 (FR-AI-04): the platform's AI switch and monthly spending cap. Months follow India time. */
export default async function AdminAiPage() {
  const principal = await requireAdmin();
  const s = await (await adminService()).aiSettings(principal);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">AI</h1>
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
            {usd(s.spentUsd)} of {usd(s.monthlyCapUsd)}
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
        title="Change"
        description="Off stops every new AI request at once; a running one still finishes. At the cap, new requests wait for the next month."
      >
        <ActionForm action={setAiSettingsAction} hidden={{}} className="flex max-w-md flex-col gap-3">
          <label className="block text-sm font-medium">
            AI
            <select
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
