'use server';
/**
 * Admin console server actions (P1 S8; FR-ADM-02, SEC-17). The principal comes from the server-side session and
 * the database re-checks the platform-admin grant, TOTP and step-up on every call; the workspace id in the form
 * is only a selector. Every action is registered in tests/isolation/src/actions.ts; the cross-workspace reach is
 * by design and its authorization is probed by tests/isolation/src/admin.test.ts.
 */
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { type ActionState, field, runAction } from '@/lib/actions';
import { adminContext, adminService, requireAdmin, totpVerifier } from '@/lib/admin';

/** SEC-17: the console's TOTP step-up for this session (15 minutes; 5 wrong codes lock it for 15 minutes). */
export async function adminStepUpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const { principal } = await adminContext();
  const state = await runAction(async () => {
    await (await adminService()).stepUp(principal, field(form, 'code'), await totpVerifier());
  });
  if (state.error) return state;
  // P3 S10c: the console menu is drawn by the admin layout, which was rendered before the step-up; refresh it.
  revalidatePath('/admin', 'layout');
  redirect('/admin/workspaces');
}

/** P3 S10a (FR-ABU-01): close an abuse report as dismissed or actioned, with a reason (audited). */
export async function resolveAbuseReportAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const principal = await requireAdmin();
  return runAction(async () => {
    const status = field(form, 'status');
    const { changed } = await (
      await adminService()
    ).resolveAbuseReport(principal, {
      reportId: field(form, 'reportId'),
      status,
      note: field(form, 'note'),
    });
    revalidatePath('/admin/abuse');
    if (!changed) return { ok: 'Nothing changed: the report was already closed.' };
    return { ok: status === 'actioned' ? 'Report closed as actioned.' : 'Report dismissed.' };
  });
}

/** FR-ADM-02 / FR-WS-04: suspend or unsuspend a workspace with a reason; its sites switch at once (S7 D12). */
export async function setWorkspaceStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const principal = await requireAdmin();
  return runAction(async () => {
    const status = field(form, 'status');
    const { changed } = await (
      await adminService()
    ).setWorkspaceStatus(principal, {
      workspaceId: field(form, 'workspaceId'),
      status,
      reason: field(form, 'reason'),
    });
    revalidatePath('/admin', 'layout');
    if (!changed) return { ok: 'Nothing changed: the workspace already had that status.' };
    return { ok: status === 'suspended' ? 'Workspace suspended.' : 'Workspace reactivated.' };
  });
}

/** P4 S2 (FR-AI-04): the AI switch and monthly cap, with a reason (audited). */
export async function setAiSettingsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const principal = await requireAdmin();
  return runAction(async () => {
    const { changed } = await (
      await adminService()
    ).setAiSettings(principal, {
      enabled: field(form, 'enabled'),
      monthlyCapUsd: field(form, 'monthlyCapUsd'),
      reason: field(form, 'reason'),
    });
    revalidatePath('/admin/ai');
    return { ok: changed ? 'Saved.' : 'Nothing changed: these are the current values.' };
  });
}

/** P4 S2 (FR-AI-04): add AI credits to a workspace, with a reason (audited). */
export async function addAiCreditsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const principal = await requireAdmin();
  return runAction(async () => {
    const { added, credits } = await (
      await adminService()
    ).addAiCredits(principal, {
      workspaceId: field(form, 'workspaceId'),
      credits: field(form, 'credits'),
      requestId: field(form, 'requestId'),
      reason: field(form, 'reason'),
    });
    revalidatePath('/admin/workspaces/[id]', 'page');
    return {
      ok: added ? `Added ${credits} AI credits.` : 'Nothing changed: these credits were already added.',
    };
  });
}
