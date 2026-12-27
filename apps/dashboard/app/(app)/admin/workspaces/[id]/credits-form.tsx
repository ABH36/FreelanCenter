'use client';
import { addAiCreditsAction } from '@/app/actions/admin';
import { ActionForm, SmallButton } from '@/components/action-form';
import { Field } from '@/components/ui';

/**
 * Adds AI credits with a reason (P4 S2). `requestId` comes from the server render, so a form sent twice adds once; the
 * page renders a new one after each success.
 */
export function CreditsForm({
  workspaceId,
  requestId,
  max,
}: {
  workspaceId: string;
  requestId: string;
  max: number;
}) {
  return (
    <ActionForm
      action={addAiCreditsAction}
      hidden={{ workspaceId, requestId }}
      confirm="Add these credits? They cannot be taken back."
      confirmLabel="Add credits"
      className="flex max-w-md flex-col gap-3"
    >
      <Field id="credits" label="Credits to add" type="number" min={1} max={max} step={1} required />
      <Field id="credits-reason" name="reason" label="Reason" required minLength={3} maxLength={500} />
      <div>
        <SmallButton variant="primary">Add credits</SmallButton>
      </div>
    </ActionForm>
  );
}
