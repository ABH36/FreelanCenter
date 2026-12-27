/**
 * The nightly AI credit check (P4 S2, FR-AI-04): closes requests whose process ended before they settled and compares
 * the ledger, the jobs and the platform's monthly counters. It runs across workspaces with no context at all and reads
 * nothing but the counts of app.ai_reconcile(). A mismatch is logged as an error (an alert) and never repaired here.
 */
import type { TenantDatabase } from '@platform/db';
import type { Logger } from '@platform/logger';

export interface AiReconciliation {
  expired: number;
  jobMismatches: number;
  negativeBalances: number;
  monthMismatches: number;
}

export function createAiReconciler(deps: { db: TenantDatabase; logger?: Logger }) {
  return {
    async reconcile(): Promise<AiReconciliation> {
      const [row] = await deps.db.withSystem(
        (tx) =>
          tx.$queryRaw<
            Array<{
              expired: number;
              job_mismatches: bigint;
              negative_balances: bigint;
              month_mismatches: bigint;
            }>
          >`SELECT expired, job_mismatches, negative_balances, month_mismatches FROM app.ai_reconcile()`,
      );
      if (!row) throw new Error('app.ai_reconcile returned nothing');
      const result = {
        expired: row.expired,
        jobMismatches: Number(row.job_mismatches),
        negativeBalances: Number(row.negative_balances),
        monthMismatches: Number(row.month_mismatches),
      };
      if (result.jobMismatches + result.negativeBalances + result.monthMismatches > 0)
        deps.logger?.error('ai.credits.mismatch', new Error('AI credit records do not add up'), {
          ...result,
        });
      else deps.logger?.info('ai.credits.reconciled', { ...result });
      return result;
    },
  };
}
