-- P4 S2 (FR-AI-04, FR-AI-06; plan approved by the Owner 2026-12-26): AI credits.
--
--   ai_settings         one row: the platform switch (starts off), the monthly spending cap, the monthly grant.
--   ai_models           one row per tier: the model id and its prices. Changed by a reviewed migration.
--   ai_platform_months  what the platform has spent and reserved per month; its row lock serialises the cap.
--   ai_jobs             one AI request of a workspace: who, project, model, tokens, cost, result. No prompt text.
--   ai_credit_ledger    append-only credit entries of a workspace; the balance is always their sum.
--
-- Units: 1 credit = 1,000 millicredits (mc) = USD 0.01, so 1 mc = 10 micro-USD. Months start on the 1st, India time.
-- A request reserves credits before the model is called and settles afterwards: the reservation is refunded in full,
-- and a successful request then pays its real cost (never more than was reserved). A failed request pays nothing; its
-- real cost still counts against the platform cap. Monthly credits are spent first and end with the month (their
-- entries carry the month); topped-up credits stay.
--
-- No application role writes these tables: app_user reads its own workspace's jobs and ledger, and every write goes
-- through the functions below. Lock order everywhere: the workspace's advisory lock, then jobs, then month rows from
-- the oldest month to the newest.

CREATE TYPE "app"."ai_job_status" AS ENUM ('reserved', 'succeeded', 'failed', 'expired');
CREATE TYPE "app"."ai_credit_entry" AS ENUM ('grant', 'topup', 'reserve', 'refund', 'commit');
CREATE TYPE "app"."ai_credit_bucket" AS ENUM ('monthly', 'topup');

CREATE TABLE "app"."ai_settings" (
    "id" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "monthly_cap_micros" BIGINT NOT NULL DEFAULT 25000000,
    "monthly_grant" INTEGER NOT NULL DEFAULT 200000,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_settings_single_row_check" CHECK ("id"),
    CONSTRAINT "ai_settings_monthly_cap_check" CHECK ("monthly_cap_micros" BETWEEN 0 AND 1000000000),
    CONSTRAINT "ai_settings_monthly_grant_check" CHECK ("monthly_grant" BETWEEN 0 AND 10000000)
);
INSERT INTO "app"."ai_settings" ("id") VALUES (true);

CREATE TABLE "app"."ai_models" (
    "tier" TEXT NOT NULL,
    "model_id" TEXT NOT NULL,
    "input_micros" INTEGER NOT NULL,
    "cache_write_micros" INTEGER NOT NULL,
    "cache_read_micros" INTEGER NOT NULL,
    "output_micros" INTEGER NOT NULL,

    CONSTRAINT "ai_models_pkey" PRIMARY KEY ("tier"),
    CONSTRAINT "ai_models_model_id_key" UNIQUE ("model_id"),
    CONSTRAINT "ai_models_tier_check" CHECK ("tier" IN ('heavy', 'light')),
    CONSTRAINT "ai_models_model_id_check" CHECK ("model_id" ~ '^claude-[a-z0-9-]{3,60}$'),
    CONSTRAINT "ai_models_prices_check"
      CHECK (LEAST("input_micros", "cache_write_micros", "cache_read_micros", "output_micros") > 0)
);
-- Micro-USD per million tokens (the same values as DEFAULT_AI_SETTINGS in packages/ai, read 2026-12-25).
INSERT INTO "app"."ai_models" ("tier", "model_id", "input_micros", "cache_write_micros", "cache_read_micros", "output_micros")
VALUES ('heavy', 'claude-sonnet-5-6', 2000000, 2500000, 100000, 10000000),
       ('light', 'claude-haiku-5-5', 100000, 125000, 10000, 500000);

CREATE TABLE "app"."ai_platform_months" (
    "period" DATE NOT NULL,
    "spent_micros" BIGINT NOT NULL DEFAULT 0,
    "reserved_micros" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "ai_platform_months_pkey" PRIMARY KEY ("period"),
    CONSTRAINT "ai_platform_months_period_check" CHECK (EXTRACT(DAY FROM "period") = 1),
    CONSTRAINT "ai_platform_months_amounts_check" CHECK ("spent_micros" >= 0 AND "reserved_micros" >= 0)
);

CREATE TABLE "app"."ai_jobs" (
    "id" UUID NOT NULL DEFAULT app.uuid_generate_v7(),
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "idempotency_key" UUID NOT NULL,
    "period" DATE NOT NULL,
    "task" TEXT NOT NULL,
    "model_id" TEXT NOT NULL,
    "prompt_id" TEXT NOT NULL,
    "prompt_version" INTEGER NOT NULL,
    "status" "app"."ai_job_status" NOT NULL DEFAULT 'reserved',
    "reserved" INTEGER NOT NULL,
    "charged" INTEGER NOT NULL DEFAULT 0,
    "cost_micros" BIGINT NOT NULL DEFAULT 0,
    "unconfirmed_cost_micros" BIGINT NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_write_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_read_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "failure_code" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settled_at" TIMESTAMPTZ(6),

    CONSTRAINT "ai_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_jobs_task_check" CHECK ("task" ~ '^[a-z][a-z-]{1,39}$'),
    CONSTRAINT "ai_jobs_prompt_id_check" CHECK ("prompt_id" ~ '^[a-z][a-z0-9-]{1,59}$'),
    CONSTRAINT "ai_jobs_failure_code_check" CHECK ("failure_code" IS NULL OR "failure_code" ~ '^[a-z][a-z-]{1,39}$'),
    CONSTRAINT "ai_jobs_amounts_check" CHECK ("reserved" > 0 AND "charged" BETWEEN 0 AND "reserved"
      AND "cost_micros" >= 0 AND "unconfirmed_cost_micros" >= 0
      AND LEAST("input_tokens", "cache_write_tokens", "cache_read_tokens", "output_tokens", "attempts") >= 0),
    -- Open with nothing charged, or closed; only a success is charged and only a failure has a code.
    CONSTRAINT "ai_jobs_status_check" CHECK (
      ("settled_at" IS NULL) = ("status" = 'reserved')
      AND ("charged" = 0 OR "status" = 'succeeded')
      AND ("failure_code" IS NOT NULL) = ("status" IN ('failed', 'expired')))
);
CREATE UNIQUE INDEX "ai_jobs_workspace_id_id_key" ON "app"."ai_jobs"("workspace_id", "id");
CREATE UNIQUE INDEX "ai_jobs_workspace_id_idempotency_key_key" ON "app"."ai_jobs"("workspace_id", "idempotency_key");
CREATE INDEX "ai_jobs_workspace_id_project_id_idx" ON "app"."ai_jobs"("workspace_id", "project_id");
CREATE INDEX "ai_jobs_status_created_at_idx" ON "app"."ai_jobs"("status", "created_at");
ALTER TABLE "app"."ai_jobs" ADD CONSTRAINT "ai_jobs_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "app"."workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."ai_jobs" ADD CONSTRAINT "ai_jobs_workspace_id_project_id_fkey"
  FOREIGN KEY ("workspace_id", "project_id") REFERENCES "app"."projects"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "app"."ai_credit_ledger" (
    "id" UUID NOT NULL DEFAULT app.uuid_generate_v7(),
    "workspace_id" UUID NOT NULL,
    "job_id" UUID,
    "entry_type" "app"."ai_credit_entry" NOT NULL,
    "bucket" "app"."ai_credit_bucket" NOT NULL,
    "period" DATE NOT NULL,
    "amount" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_credit_ledger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_credit_ledger_period_check" CHECK (EXTRACT(DAY FROM "period") = 1),
    CONSTRAINT "ai_credit_ledger_entry_check" CHECK (
      CASE "entry_type"
        WHEN 'grant' THEN "amount" > 0 AND "bucket" = 'monthly' AND "job_id" IS NULL
        WHEN 'topup' THEN "amount" > 0 AND "bucket" = 'topup' AND "job_id" IS NULL
        WHEN 'refund' THEN "amount" > 0 AND "job_id" IS NOT NULL
        ELSE "amount" < 0 AND "job_id" IS NOT NULL
      END)
);
CREATE UNIQUE INDEX "ai_credit_ledger_workspace_id_idempotency_key_key"
  ON "app"."ai_credit_ledger"("workspace_id", "idempotency_key");
CREATE INDEX "ai_credit_ledger_workspace_id_created_at_idx" ON "app"."ai_credit_ledger"("workspace_id", "created_at" DESC);
CREATE INDEX "ai_credit_ledger_workspace_id_job_id_idx" ON "app"."ai_credit_ledger"("workspace_id", "job_id");
ALTER TABLE "app"."ai_credit_ledger" ADD CONSTRAINT "ai_credit_ledger_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "app"."workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."ai_credit_ledger" ADD CONSTRAINT "ai_credit_ledger_workspace_id_job_id_fkey"
  FOREIGN KEY ("workspace_id", "job_id") REFERENCES "app"."ai_jobs"("workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only for every role, the owner of the table included (the audit_logs pattern).
CREATE FUNCTION app.ai_credit_ledger_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'ai_credit_ledger is append-only (% rejected)', TG_OP USING ERRCODE = '42501';
END
$$;
REVOKE ALL ON FUNCTION app.ai_credit_ledger_append_only() FROM PUBLIC;
CREATE TRIGGER ai_credit_ledger_append_only BEFORE UPDATE OR DELETE ON "app"."ai_credit_ledger"
  FOR EACH ROW EXECUTE FUNCTION app.ai_credit_ledger_append_only();
CREATE TRIGGER ai_credit_ledger_no_truncate BEFORE TRUNCATE ON "app"."ai_credit_ledger"
  FOR EACH STATEMENT EXECUTE FUNCTION app.ai_credit_ledger_append_only();

-- ------------------------------------------------------------------------------------------- RLS and privileges
ALTER TABLE "app"."ai_settings" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE "app"."ai_models" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE "app"."ai_platform_months" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE "app"."ai_jobs" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE "app"."ai_credit_ledger" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

-- Members who may use AI (rbac `ai.use`) read their workspace's jobs and ledger. No member writes either.
CREATE POLICY ai_user_select ON "app"."ai_jobs" FOR SELECT TO app_user
  USING (workspace_id = app.current_workspace()
         AND (SELECT app.current_member_role()) IN ('owner', 'admin', 'editor'));
CREATE POLICY ai_user_select ON "app"."ai_credit_ledger" FOR SELECT TO app_user
  USING (workspace_id = app.current_workspace()
         AND (SELECT app.current_member_role()) IN ('owner', 'admin', 'editor'));
GRANT SELECT ON "app"."ai_jobs", "app"."ai_credit_ledger" TO app_user;

CREATE POLICY definer_select ON "app"."ai_settings" FOR SELECT TO svc_definer USING (true);
CREATE POLICY definer_update ON "app"."ai_settings" FOR UPDATE TO svc_definer USING (true) WITH CHECK (true);
CREATE POLICY definer_select ON "app"."ai_models" FOR SELECT TO svc_definer USING (true);
CREATE POLICY definer_update ON "app"."ai_models" FOR UPDATE TO svc_definer USING (true) WITH CHECK (true);
CREATE POLICY definer_select ON "app"."ai_platform_months" FOR SELECT TO svc_definer USING (true);
CREATE POLICY definer_insert ON "app"."ai_platform_months" FOR INSERT TO svc_definer WITH CHECK (true);
CREATE POLICY definer_update ON "app"."ai_platform_months" FOR UPDATE TO svc_definer USING (true) WITH CHECK (true);
CREATE POLICY definer_select ON "app"."ai_jobs" FOR SELECT TO svc_definer USING (true);
CREATE POLICY definer_insert ON "app"."ai_jobs" FOR INSERT TO svc_definer WITH CHECK (true);
CREATE POLICY definer_update ON "app"."ai_jobs" FOR UPDATE TO svc_definer USING (true) WITH CHECK (true);
CREATE POLICY definer_select ON "app"."ai_credit_ledger" FOR SELECT TO svc_definer USING (true);
CREATE POLICY definer_insert ON "app"."ai_credit_ledger" FOR INSERT TO svc_definer WITH CHECK (true);
GRANT SELECT ON "app"."ai_settings", "app"."ai_models", "app"."ai_platform_months", "app"."ai_jobs",
  "app"."ai_credit_ledger" TO svc_definer;
GRANT UPDATE (enabled, monthly_cap_micros, monthly_grant, updated_by, updated_at) ON "app"."ai_settings" TO svc_definer;
GRANT UPDATE (model_id, input_micros, cache_write_micros, cache_read_micros, output_micros)
  ON "app"."ai_models" TO svc_definer;
GRANT INSERT, UPDATE (spent_micros, reserved_micros) ON "app"."ai_platform_months" TO svc_definer;
GRANT INSERT ON "app"."ai_jobs", "app"."ai_credit_ledger" TO svc_definer;
GRANT UPDATE (status, charged, cost_micros, unconfirmed_cost_micros, input_tokens, cache_write_tokens,
  cache_read_tokens, output_tokens, attempts, failure_code, settled_at) ON "app"."ai_jobs" TO svc_definer;

-- ------------------------------------------------------------------------------------------- helpers (no executor)
CREATE FUNCTION app.ai_current_period() RETURNS date
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.date_trunc('month', pg_catalog.timezone('Asia/Kolkata', pg_catalog.now()))::date
$$;

CREATE FUNCTION app.ai_lock_workspace(p_workspace_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = '' AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ai_credits:' || p_workspace_id::text, 0))
$$;

-- Credits left per bucket this month. The month's grant is written at first need, so until then it is added here.
CREATE FUNCTION app.ai_available(p_workspace_id uuid) RETURNS TABLE (monthly bigint, topup bigint)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE(pg_catalog.sum(l.amount) FILTER (WHERE l.bucket = 'monthly' AND l.period = p.period), 0)
           + CASE WHEN pg_catalog.count(*) FILTER (WHERE l.entry_type = 'grant' AND l.period = p.period) = 0
                  THEN (SELECT s.monthly_grant FROM app.ai_settings s) ELSE 0 END,
         COALESCE(pg_catalog.sum(l.amount) FILTER (WHERE l.bucket = 'topup'), 0)
    FROM (SELECT app.ai_current_period() AS period) p
    LEFT JOIN app.ai_credit_ledger l ON l.workspace_id = p_workspace_id
   GROUP BY p.period
$$;

-- Closes an open job: gives the whole reservation back to the buckets it came from, then takes the charge from them
-- (monthly first), and moves the platform month from reserved to spent. The caller holds the workspace lock.
CREATE FUNCTION app.ai_close_job(
  p_job_id uuid, p_status app.ai_job_status, p_charge integer, p_cost_micros bigint, p_unconfirmed_micros bigint,
  p_input integer, p_cache_write integer, p_cache_read integer, p_output integer, p_attempts integer,
  p_failure_code text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  v_job app.ai_jobs%ROWTYPE;
  v_left integer := p_charge;
  v_take integer;
  v_entry record;
BEGIN
  SELECT * INTO v_job FROM app.ai_jobs j WHERE j.id = p_job_id AND j.status = 'reserved' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  FOR v_entry IN
    SELECT l.bucket, l.period, -l.amount AS held FROM app.ai_credit_ledger l
     WHERE l.workspace_id = v_job.workspace_id AND l.job_id = v_job.id AND l.entry_type = 'reserve'
     ORDER BY l.bucket
  LOOP
    INSERT INTO app.ai_credit_ledger (workspace_id, job_id, entry_type, bucket, period, amount, idempotency_key)
    VALUES (v_job.workspace_id, v_job.id, 'refund', v_entry.bucket, v_entry.period, v_entry.held,
            'job:' || v_job.id || ':refund:' || v_entry.bucket);
    v_take := LEAST(v_left, v_entry.held);
    IF v_take > 0 THEN
      INSERT INTO app.ai_credit_ledger (workspace_id, job_id, entry_type, bucket, period, amount, idempotency_key)
      VALUES (v_job.workspace_id, v_job.id, 'commit', v_entry.bucket, v_entry.period, -v_take,
              'job:' || v_job.id || ':commit:' || v_entry.bucket);
      v_left := v_left - v_take;
    END IF;
  END LOOP;
  UPDATE app.ai_jobs
     SET status = p_status, charged = p_charge, cost_micros = p_cost_micros,
         unconfirmed_cost_micros = p_unconfirmed_micros, input_tokens = p_input, cache_write_tokens = p_cache_write,
         cache_read_tokens = p_cache_read, output_tokens = p_output, attempts = p_attempts,
         failure_code = p_failure_code, settled_at = pg_catalog.now()
   WHERE id = v_job.id;
  UPDATE app.ai_platform_months
     SET reserved_micros = reserved_micros - v_job.reserved::bigint * 10,
         spent_micros = spent_micros + p_cost_micros + p_unconfirmed_micros
   WHERE period = v_job.period;
  RETURN true;
END
$$;

-- A job whose process ended before it settled. The customer pays nothing; the platform assumes the worst cost.
CREATE FUNCTION app.ai_expire_job(p_job_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path = '' AS $$
  SELECT COALESCE((SELECT app.ai_close_job(j.id, 'expired', 0, 0, j.reserved::bigint * 10, 0, 0, 0, 0, 0, 'interrupted')
                     FROM app.ai_jobs j WHERE j.id = p_job_id), false)
$$;

-- ------------------------------------------------------------------------------------------- members (app_user)
CREATE FUNCTION app.ai_active_models()
RETURNS TABLE (tier text, model_id text, input_micros integer, cache_write_micros integer, cache_read_micros integer,
               output_micros integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.tier, m.model_id, m.input_micros, m.cache_write_micros, m.cache_read_micros, m.output_micros
    FROM app.ai_models m
$$;

-- The current workspace's credits; no row for anyone who may not use AI.
CREATE FUNCTION app.ai_credit_balance()
RETURNS TABLE (enabled boolean, period date, monthly bigint, topup bigint, held bigint, monthly_grant integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.enabled, app.ai_current_period(), a.monthly, a.topup,
         (SELECT COALESCE(pg_catalog.sum(j.reserved), 0) FROM app.ai_jobs j
           WHERE j.workspace_id = app.current_workspace() AND j.status = 'reserved'),
         s.monthly_grant
    FROM app.ai_settings s, app.ai_available(app.current_workspace()) a
   WHERE app.current_member_role() IN ('owner', 'admin', 'editor')
$$;

-- Takes credits for one AI request of the current member. Outcomes: `reserved` (the call may start and may cost at
-- most `reserved`), `duplicate` (this key was used before; nothing is taken), `key_mismatch`, `disabled`, `no_project`,
-- `archived`, `model_changed`, `insufficient`, `platform_limit`. At most 30 credits are held; with fewer left, all of
-- them, as long as the first call (p_minimum) fits.
CREATE FUNCTION app.ai_reserve(
  p_project_id uuid, p_key uuid, p_task text, p_model_id text, p_prompt_id text, p_prompt_version integer,
  p_minimum integer
) RETURNS TABLE (outcome text, job_id uuid, job_status app.ai_job_status, reserved integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  c_maximum constant integer := 30000;
  c_stale constant interval := interval '15 minutes';
  v_workspace uuid := app.current_workspace();
  v_period date := app.ai_current_period();
  v_settings app.ai_settings%ROWTYPE;
  v_job app.ai_jobs%ROWTYPE;
  v_project_status app.project_status;
  v_stale uuid;
  v_monthly bigint;
  v_topup bigint;
  v_amount integer;
  v_from_monthly integer;
BEGIN
  IF v_workspace IS NULL OR COALESCE(app.current_member_role() NOT IN ('owner', 'admin', 'editor'), true)
     OR NOT app.workspace_writable() THEN
    RAISE EXCEPTION 'not allowed to use AI in this workspace' USING ERRCODE = '42501';
  END IF;
  IF p_key IS NULL OR p_minimum IS NULL OR p_minimum NOT BETWEEN 1 AND c_maximum THEN
    RAISE EXCEPTION 'an idempotency key and a minimum of 1 to % are required', c_maximum USING ERRCODE = '22023';
  END IF;
  PERFORM app.ai_lock_workspace(v_workspace);

  SELECT * INTO v_job FROM app.ai_jobs j WHERE j.workspace_id = v_workspace AND j.idempotency_key = p_key;
  IF FOUND THEN
    IF v_job.project_id IS DISTINCT FROM p_project_id OR v_job.task IS DISTINCT FROM p_task
       OR v_job.user_id IS DISTINCT FROM app.current_actor_user() THEN
      RETURN QUERY SELECT 'key_mismatch'::text, NULL::uuid, NULL::app.ai_job_status, 0;
    ELSE
      RETURN QUERY SELECT 'duplicate'::text, v_job.id, v_job.status, 0;
    END IF;
    RETURN;
  END IF;

  SELECT * INTO v_settings FROM app.ai_settings;
  IF NOT v_settings.enabled THEN
    RETURN QUERY SELECT 'disabled'::text, NULL::uuid, NULL::app.ai_job_status, 0;
    RETURN;
  END IF;
  SELECT p.status INTO v_project_status FROM app.projects p
   WHERE p.id = p_project_id AND p.workspace_id = v_workspace AND p.deleted_at IS NULL;
  IF NOT FOUND OR v_project_status = 'archived' THEN
    RETURN QUERY SELECT CASE WHEN v_project_status = 'archived' THEN 'archived' ELSE 'no_project' END,
      NULL::uuid, NULL::app.ai_job_status, 0;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.ai_models m WHERE m.model_id = p_model_id) THEN
    RETURN QUERY SELECT 'model_changed'::text, NULL::uuid, NULL::app.ai_job_status, 0;
    RETURN;
  END IF;

  FOR v_stale IN
    SELECT j.id FROM app.ai_jobs j
     WHERE j.workspace_id = v_workspace AND j.status = 'reserved' AND j.created_at < pg_catalog.now() - c_stale
     ORDER BY j.period, j.created_at
  LOOP
    PERFORM app.ai_expire_job(v_stale);
  END LOOP;

  IF v_settings.monthly_grant > 0 THEN
    INSERT INTO app.ai_credit_ledger (workspace_id, entry_type, bucket, period, amount, idempotency_key)
    VALUES (v_workspace, 'grant', 'monthly', v_period, v_settings.monthly_grant, 'grant:' || v_period)
    ON CONFLICT (workspace_id, idempotency_key) DO NOTHING;
  END IF;
  SELECT a.monthly, a.topup INTO v_monthly, v_topup FROM app.ai_available(v_workspace) a;
  v_amount := LEAST(c_maximum, v_monthly + v_topup);
  IF v_amount < p_minimum THEN
    RETURN QUERY SELECT 'insufficient'::text, NULL::uuid, NULL::app.ai_job_status, 0;
    RETURN;
  END IF;

  INSERT INTO app.ai_platform_months (period) VALUES (v_period) ON CONFLICT (period) DO NOTHING;
  UPDATE app.ai_platform_months m SET reserved_micros = m.reserved_micros + v_amount::bigint * 10
   WHERE m.period = v_period
     AND m.spent_micros + m.reserved_micros + v_amount::bigint * 10 <= v_settings.monthly_cap_micros;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'platform_limit'::text, NULL::uuid, NULL::app.ai_job_status, 0;
    RETURN;
  END IF;

  INSERT INTO app.ai_jobs (workspace_id, project_id, user_id, idempotency_key, period, task, model_id, prompt_id,
                           prompt_version, reserved)
  VALUES (v_workspace, p_project_id, app.current_actor_user(), p_key, v_period, p_task, p_model_id, p_prompt_id,
          p_prompt_version, v_amount)
  RETURNING * INTO v_job;
  v_from_monthly := LEAST(v_amount, v_monthly);
  INSERT INTO app.ai_credit_ledger (workspace_id, job_id, entry_type, bucket, period, amount, idempotency_key)
  SELECT v_workspace, v_job.id, 'reserve', b.bucket, v_period, -b.amount, 'job:' || v_job.id || ':reserve:' || b.bucket
    FROM (VALUES ('monthly'::app.ai_credit_bucket, v_from_monthly),
                 ('topup'::app.ai_credit_bucket, v_amount - v_from_monthly)) AS b (bucket, amount)
   WHERE b.amount > 0;
  RETURN QUERY SELECT 'reserved'::text, v_job.id, v_job.status, v_amount;
END
$$;

-- Ends a request the current member started. No role check: a member removed or a workspace suspended while the model
-- was answering must still settle. Repeating it changes nothing. Returns the job as it now stands (no row: not theirs).
CREATE FUNCTION app.ai_settle(
  p_job_id uuid, p_failure_code text, p_cost_micros bigint, p_unconfirmed_micros bigint, p_input integer,
  p_cache_write integer, p_cache_read integer, p_output integer, p_attempts integer
) RETURNS TABLE (changed boolean, job_status app.ai_job_status, charged integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := app.current_workspace();
  v_reserved integer;
  v_changed boolean;
BEGIN
  SELECT j.reserved INTO v_reserved FROM app.ai_jobs j
   WHERE j.id = p_job_id AND j.workspace_id = v_workspace AND j.user_id = app.current_actor_user();
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM app.ai_lock_workspace(v_workspace);
  v_changed := app.ai_close_job(p_job_id,
    CASE WHEN p_failure_code IS NULL THEN 'succeeded' ELSE 'failed' END::app.ai_job_status,
    CASE WHEN p_failure_code IS NULL THEN LEAST((p_cost_micros + 9) / 10, v_reserved)::integer ELSE 0 END,
    p_cost_micros, p_unconfirmed_micros, p_input, p_cache_write, p_cache_read, p_output, p_attempts, p_failure_code);
  RETURN QUERY SELECT v_changed, j.status, j.charged FROM app.ai_jobs j WHERE j.id = p_job_id;
END
$$;

-- Nightly check, across workspaces, so only with no context at all (`withSystem`; the app.outbox_pending rule): closes
-- requests that never settled and counts records that do not add up. It repairs nothing else.
CREATE FUNCTION app.ai_reconcile()
RETURNS TABLE (expired integer, job_mismatches bigint, negative_balances bigint, month_mismatches bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_expired integer := 0;
  v_from date := (app.ai_current_period() - interval '1 month')::date;
  v_job record;
BEGIN
  IF app.current_workspace() IS NOT NULL OR app.current_actor_user() IS NOT NULL THEN
    RAISE EXCEPTION 'reconciliation runs without a workspace or an actor' USING ERRCODE = '42501';
  END IF;
  FOR v_job IN
    SELECT j.id, j.workspace_id FROM app.ai_jobs j
     WHERE j.status = 'reserved' AND j.created_at < pg_catalog.now() - interval '15 minutes'
     ORDER BY j.period, j.created_at LIMIT 100
  LOOP
    -- Never waits for a workspace while holding a month row; a busy workspace closes its own old requests.
    IF pg_catalog.pg_try_advisory_xact_lock(
         pg_catalog.hashtextextended('ai_credits:' || v_job.workspace_id::text, 0)) THEN
      IF app.ai_expire_job(v_job.id) THEN
        v_expired := v_expired + 1;
      END IF;
    END IF;
  END LOOP;
  RETURN QUERY SELECT v_expired,
    (SELECT pg_catalog.count(*) FROM app.ai_jobs j
      WHERE j.period >= v_from
        AND (SELECT COALESCE(pg_catalog.sum(l.amount), 0) FROM app.ai_credit_ledger l
              WHERE l.workspace_id = j.workspace_id AND l.job_id = j.id)
            <> -(CASE WHEN j.status = 'reserved' THEN j.reserved ELSE j.charged END)),
    (SELECT pg_catalog.count(*) FROM (
       SELECT 1 FROM app.ai_credit_ledger l
        GROUP BY l.workspace_id, l.bucket, CASE WHEN l.bucket = 'monthly' THEN l.period END
       HAVING pg_catalog.sum(l.amount) < 0) n),
    (SELECT pg_catalog.count(*) FROM app.ai_platform_months m
       LEFT JOIN (SELECT j.period,
                         pg_catalog.sum(j.cost_micros + j.unconfirmed_cost_micros) AS spent,
                         pg_catalog.sum(j.reserved::bigint * 10) FILTER (WHERE j.status = 'reserved') AS held
                    FROM app.ai_jobs j WHERE j.period >= v_from GROUP BY j.period) t ON t.period = m.period
      WHERE m.period >= v_from
        AND (m.spent_micros <> COALESCE(t.spent, 0) OR m.reserved_micros <> COALESCE(t.held, 0)));
END
$$;

-- ------------------------------------------------------------------------------------------- admin console (app_admin)
CREATE FUNCTION app.admin_get_ai_settings(p_user_id uuid, p_session_id uuid)
RETURNS TABLE (enabled boolean, monthly_cap_micros bigint, monthly_grant integer, updated_at timestamptz, period date,
               spent_micros bigint, reserved_micros bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  RETURN QUERY
    SELECT s.enabled, s.monthly_cap_micros, s.monthly_grant, s.updated_at, p.period,
           COALESCE(m.spent_micros, 0), COALESCE(m.reserved_micros, 0)
      FROM app.ai_settings s
     CROSS JOIN (SELECT app.ai_current_period() AS period) p
      LEFT JOIN app.ai_platform_months m ON m.period = p.period;
END
$$;

-- The platform switch and the monthly cap, with a reason. False when nothing changed.
CREATE FUNCTION app.admin_set_ai_settings(
  p_user_id uuid, p_session_id uuid, p_enabled boolean, p_monthly_cap_micros bigint, p_reason text,
  p_correlation_id text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_old app.ai_settings%ROWTYPE;
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  IF p_enabled IS NULL OR p_monthly_cap_micros IS NULL OR p_monthly_cap_micros NOT BETWEEN 0 AND 1000000000 THEN
    RAISE EXCEPTION 'a switch position and a cap of 0 to 1000 USD are required' USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'a reason of 3 to 500 characters is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_old FROM app.ai_settings FOR UPDATE;
  IF v_old.enabled = p_enabled AND v_old.monthly_cap_micros = p_monthly_cap_micros THEN
    RETURN false;
  END IF;
  UPDATE app.ai_settings SET enabled = p_enabled, monthly_cap_micros = p_monthly_cap_micros, updated_by = p_user_id,
         updated_at = pg_catalog.now();
  PERFORM app.admin_audit(p_user_id, NULL, 'admin.ai_settings.changed', 'ai_settings', NULL, 'success',
    p_correlation_id, pg_catalog.jsonb_build_object(
      'enabled', p_enabled, 'previous_enabled', v_old.enabled,
      'monthly_cap_micros', p_monthly_cap_micros, 'previous_monthly_cap_micros', v_old.monthly_cap_micros,
      'reason', pg_catalog.btrim(p_reason)));
  RETURN true;
END
$$;

-- One workspace's credits (no row: unknown workspace). Audited like the workspace view it is shown on.
CREATE FUNCTION app.admin_get_ai_credits(
  p_user_id uuid, p_session_id uuid, p_workspace_id uuid, p_correlation_id text
) RETURNS TABLE (monthly bigint, topup bigint, held bigint, monthly_grant integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  IF NOT EXISTS (SELECT 1 FROM app.workspaces w WHERE w.id = p_workspace_id) THEN
    RETURN;
  END IF;
  PERFORM app.admin_audit(p_user_id, p_workspace_id, 'admin.ai_credits.viewed', 'workspace', p_workspace_id::text,
    'success', p_correlation_id, NULL);
  RETURN QUERY
    SELECT a.monthly, a.topup,
           (SELECT COALESCE(pg_catalog.sum(j.reserved), 0) FROM app.ai_jobs j
             WHERE j.workspace_id = p_workspace_id AND j.status = 'reserved'),
           (SELECT s.monthly_grant FROM app.ai_settings s)
      FROM app.ai_available(p_workspace_id) a;
END
$$;

-- Adds 1 to 1,000 whole credits that do not end with the month. p_request_id makes a retried form harmless: false when
-- that request was already applied.
CREATE FUNCTION app.admin_add_ai_credits(
  p_user_id uuid, p_session_id uuid, p_workspace_id uuid, p_credits integer, p_request_id uuid, p_reason text,
  p_correlation_id text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_amount integer;
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  IF p_credits IS NULL OR p_credits NOT BETWEEN 1 AND 1000 OR p_request_id IS NULL THEN
    RAISE EXCEPTION '1 to 1000 credits and a request id are required' USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'a reason of 3 to 500 characters is required' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.workspaces w WHERE w.id = p_workspace_id) THEN
    RAISE EXCEPTION 'workspace not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app.ai_lock_workspace(p_workspace_id);
  SELECT l.amount INTO v_amount FROM app.ai_credit_ledger l
   WHERE l.workspace_id = p_workspace_id AND l.idempotency_key = 'topup:' || p_request_id;
  IF FOUND THEN
    IF v_amount <> p_credits * 1000 THEN
      RAISE EXCEPTION 'this request was already used for another amount' USING ERRCODE = '22023';
    END IF;
    RETURN false;
  END IF;
  INSERT INTO app.ai_credit_ledger (workspace_id, entry_type, bucket, period, amount, idempotency_key, created_by)
  VALUES (p_workspace_id, 'topup', 'topup', app.ai_current_period(), p_credits * 1000, 'topup:' || p_request_id,
          p_user_id);
  PERFORM app.admin_audit(p_user_id, p_workspace_id, 'admin.ai_credits.added', 'workspace', p_workspace_id::text,
    'success', p_correlation_id,
    pg_catalog.jsonb_build_object('credits', p_credits, 'reason', pg_catalog.btrim(p_reason)));
  RETURN true;
END
$$;

-- ------------------------------------------------------------------------------------------- privileges and ownership
REVOKE ALL ON FUNCTION app.ai_current_period(), app.ai_lock_workspace(uuid), app.ai_available(uuid),
  app.ai_close_job(uuid, app.ai_job_status, integer, bigint, bigint, integer, integer, integer, integer, integer, text),
  app.ai_expire_job(uuid), app.ai_active_models(), app.ai_credit_balance(),
  app.ai_reserve(uuid, uuid, text, text, text, integer, integer),
  app.ai_settle(uuid, text, bigint, bigint, integer, integer, integer, integer, integer), app.ai_reconcile(),
  app.admin_get_ai_settings(uuid, uuid), app.admin_set_ai_settings(uuid, uuid, boolean, bigint, text, text),
  app.admin_get_ai_credits(uuid, uuid, uuid, text),
  app.admin_add_ai_credits(uuid, uuid, uuid, integer, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_active_models(), app.ai_credit_balance(),
  app.ai_reserve(uuid, uuid, text, text, text, integer, integer),
  app.ai_settle(uuid, text, bigint, bigint, integer, integer, integer, integer, integer), app.ai_reconcile() TO app_user;
GRANT EXECUTE ON FUNCTION app.admin_get_ai_settings(uuid, uuid),
  app.admin_set_ai_settings(uuid, uuid, boolean, bigint, text, text),
  app.admin_get_ai_credits(uuid, uuid, uuid, text),
  app.admin_add_ai_credits(uuid, uuid, uuid, integer, uuid, text, text) TO app_admin;

-- The helpers belong to svc_definer without SECURITY DEFINER: they run only inside the functions above.
GRANT CREATE ON SCHEMA "app" TO svc_definer;
ALTER FUNCTION app.ai_current_period() OWNER TO svc_definer;
ALTER FUNCTION app.ai_lock_workspace(uuid) OWNER TO svc_definer;
ALTER FUNCTION app.ai_available(uuid) OWNER TO svc_definer;
ALTER FUNCTION app.ai_close_job(uuid, app.ai_job_status, integer, bigint, bigint, integer, integer, integer, integer, integer, text) OWNER TO svc_definer;
ALTER FUNCTION app.ai_expire_job(uuid) OWNER TO svc_definer;
ALTER FUNCTION app.ai_active_models() OWNER TO svc_definer;
ALTER FUNCTION app.ai_credit_balance() OWNER TO svc_definer;
ALTER FUNCTION app.ai_reserve(uuid, uuid, text, text, text, integer, integer) OWNER TO svc_definer;
ALTER FUNCTION app.ai_settle(uuid, text, bigint, bigint, integer, integer, integer, integer, integer) OWNER TO svc_definer;
ALTER FUNCTION app.ai_reconcile() OWNER TO svc_definer;
ALTER FUNCTION app.admin_get_ai_settings(uuid, uuid) OWNER TO svc_definer;
ALTER FUNCTION app.admin_set_ai_settings(uuid, uuid, boolean, bigint, text, text) OWNER TO svc_definer;
ALTER FUNCTION app.admin_get_ai_credits(uuid, uuid, uuid, text) OWNER TO svc_definer;
ALTER FUNCTION app.admin_add_ai_credits(uuid, uuid, uuid, integer, uuid, text, text) OWNER TO svc_definer;
REVOKE CREATE ON SCHEMA "app" FROM svc_definer;
