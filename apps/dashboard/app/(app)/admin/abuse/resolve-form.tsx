'use client';
import { resolveAbuseReportAction } from '@/app/actions/admin';
import { ActionForm, SmallButton } from '@/components/action-form';

/**
 * P3 S10a (FR-ABU-01): close an open report with a decision and a reason (3-500 characters, stored on the report and
 * in the audit row). Taking a site offline is done on the workspace page (suspend), then the report is "actioned".
 */
export function ResolveForm({ reportId }: { reportId: string }) {
  return (
    <ActionForm action={resolveAbuseReportAction} hidden={{ reportId }} className="space-y-2">
      <label className="block text-xs font-medium">
        Decision
        <select
          name="status"
          required
          defaultValue=""
          className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="" disabled>
            Choose
          </option>
          <option value="actioned">Actioned (site suspended or fixed)</option>
          <option value="dismissed">Dismissed (no abuse found)</option>
        </select>
      </label>
      <label className="block text-xs font-medium">
        Reason
        <textarea
          name="note"
          required
          minLength={3}
          maxLength={500}
          rows={2}
          placeholder="e.g. phishing form confirmed, workspace suspended"
          className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </label>
      <SmallButton variant="primary">Close report</SmallButton>
    </ActionForm>
  );
}
