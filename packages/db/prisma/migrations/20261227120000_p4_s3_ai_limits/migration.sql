-- P4 S3 (FR-AI-05; plan approved by the Owner 2026-12-27, ADR-015): how many AI requests run at once, who is next, and
-- when the provider gets a rest.
--
--   ai_settings   gains the limits: requests per member and minute, requests running per workspace and on the platform,
--                 how long a request waits for its turn, and what failed requests of a workspace may cost per day.
--   ai_queue      requests waiting for a turn. A row counts while its process keeps asking (every second or so).
--   ai_breakers   one row per model once it has failed: a pause after repeated provider failures, then one test request.
--
-- A running request is an `ai_jobs` row in status `reserved`, so the credits and the place are taken in one
-- transaction. app.ai_reserve decides about places for the whole platform one request at a time, under one advisory
-- lock (`ai_admission`). Lock order everywhere: the workspace, then admission, then jobs, then month rows from the
-- oldest month to the newest, then the breaker row.

ALTER TABLE "app"."ai_settings"
  ADD COLUMN "user_per_minute" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN "max_running" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN "max_running_per_workspace" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "queue_wait_seconds" INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN "daily_failure_micros" BIGINT NOT NULL DEFAULT 2000000,
  ADD CONSTRAINT "ai_settings_limits_check" CHECK (
    "user_per_minute" BETWEEN 1 AND 1000 AND "max_running" BETWEEN 1 AND 1000
    AND "max_running_per_workspace" BETWEEN 1 AND 1000 AND "queue_wait_seconds" BETWEEN 0 AND 60
    AND "daily_failure_micros" BETWEEN 0 AND 1000000000);

CREATE INDEX "ai_jobs_workspace_id_created_at_idx" ON "app"."ai_jobs"("workspace_id", "created_at");

CREATE TABLE "app"."ai_queue" (
    "id" UUID NOT NULL DEFAULT app.uuid_generate_v7(),
    "workspace_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_queue_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ai_queue_workspace_id_request_key_key" ON "app"."ai_queue"("workspace_id", "request_key");
ALTER TABLE "app"."ai_queue" ADD CONSTRAINT "ai_queue_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "app"."workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "app"."ai_breakers" (
    "model_id" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "trips" INTEGER NOT NULL DEFAULT 0,
    "open_until" TIMESTAMPTZ(6),
    "probe_job_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_breakers_pkey" PRIMARY KEY ("model_id"),
    CONSTRAINT "ai_breakers_state_check"
      CHECK ("failures" >= 0 AND "trips" >= 0 AND ("trips" > 0) = ("open_until" IS NOT NULL))
);

-- ------------------------------------------------------------------------------------------- RLS and privileges
ALTER TABLE "app"."ai_queue" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE "app"."ai_breakers" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

CREATE POLICY ai_user_select ON "app"."ai_queue" FOR SELECT TO app_user
  USING (workspace_id = app.current_workspace()
         AND (SELECT app.current_member_role()) IN ('owner', 'admin', 'editor'));
GRANT SELECT ON "app"."ai_queue" TO app_user;

CREATE POLICY definer_all ON "app"."ai_queue" FOR ALL TO svc_definer USING (true) WITH CHECK (true);
CREATE POLICY definer_select ON "app"."ai_breakers" FOR SELECT TO svc_definer USING (true);
CREATE POLICY definer_insert ON "app"."ai_breakers" FOR INSERT TO svc_definer WITH CHECK (true);
CREATE POLICY definer_update ON "app"."ai_breakers" FOR UPDATE TO svc_definer USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, DELETE, UPDATE (seen_at) ON "app"."ai_queue" TO svc_definer;
GRANT SELECT, INSERT, UPDATE (failures, trips, open_until, probe_job_id, updated_at) ON "app"."ai_breakers" TO svc_definer;
GRANT UPDATE (user_per_minute, max_running, max_running_per_workspace, queue_wait_seconds, daily_failure_micros)
  ON "app"."ai_settings" TO svc_definer;

-- ------------------------------------------------------------------------------------------- helpers (no executor)
-- Requests running now. The process of a request lives at most 5 minutes (the hosting limit), so an older open job
-- holds its credits until it expires but no longer a place.
CREATE FUNCTION app.ai_running() RETURNS TABLE (workspace_id uuid, running integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT j.workspace_id, pg_catalog.count(*)::integer FROM app.ai_jobs j
   WHERE j.status = 'reserved' AND j.created_at > pg_catalog.now() - interval '5 minutes'
   GROUP BY j.workspace_id
$$;

-- What the end of a request says about the provider. `up`: it answered. `down`: overloaded, failing or silent; the
-- fifth in a row starts a pause. `blocked`: our key or balance; pauses at once. After a pause one test request runs
-- and only its result counts: a good one ends the pause, a bad one doubles it (30 seconds to 5 minutes, or what the
-- provider asked for within that). True when a pause starts.
CREATE FUNCTION app.ai_track_provider(p_model_id text, p_job_id uuid, p_verdict text, p_retry_after integer)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  c_failures constant integer := 5;
  c_longest constant integer := 300;
  v_row app.ai_breakers%ROWTYPE;
  v_seconds integer;
BEGIN
  IF p_verdict <> 'up' THEN
    INSERT INTO app.ai_breakers (model_id) VALUES (p_model_id) ON CONFLICT (model_id) DO NOTHING;
  END IF;
  SELECT * INTO v_row FROM app.ai_breakers b WHERE b.model_id = p_model_id
     AND (p_verdict <> 'up' OR b.failures > 0 OR b.trips > 0) FOR UPDATE;
  IF NOT FOUND OR (v_row.trips > 0 AND v_row.probe_job_id IS DISTINCT FROM p_job_id) THEN
    RETURN false;
  END IF;
  IF p_verdict = 'up' THEN
    UPDATE app.ai_breakers SET failures = 0, trips = 0, open_until = NULL, probe_job_id = NULL,
           updated_at = pg_catalog.now()
     WHERE model_id = p_model_id;
    RETURN false;
  END IF;
  IF v_row.trips = 0 AND p_verdict = 'down' AND v_row.failures + 1 < c_failures THEN
    UPDATE app.ai_breakers SET failures = failures + 1, updated_at = pg_catalog.now() WHERE model_id = p_model_id;
    RETURN false;
  END IF;
  v_seconds := LEAST(c_longest, GREATEST(30 * (2 ^ LEAST(v_row.trips, 4))::integer, COALESCE(p_retry_after, 0)));
  UPDATE app.ai_breakers
     SET failures = failures + 1, trips = trips + 1, probe_job_id = NULL,
         open_until = pg_catalog.now() + pg_catalog.make_interval(secs => v_seconds), updated_at = pg_catalog.now()
   WHERE model_id = p_model_id;
  RETURN true;
END
$$;

-- ------------------------------------------------------------------------------------------- members (app_user)
-- The limits the service applies itself (the rest is enforced by app.ai_reserve).
CREATE FUNCTION app.ai_request_limits() RETURNS TABLE (user_per_minute integer, queue_wait_seconds integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.user_per_minute, s.queue_wait_seconds FROM app.ai_settings s
$$;

-- As in p4_s2_ai_credits, with places. New outcomes, all with `retry_after` in seconds: `wait` (no place yet: ask again
-- with the same key; nothing is held), `cooling_down` (the provider has a pause), `failure_limit` (the workspace's
-- failed requests cost too much today). The parameters are unchanged and the result only grows, so the version that
-- runs before the deployment keeps working.
DROP FUNCTION app.ai_reserve(uuid, uuid, text, text, text, integer, integer);
CREATE FUNCTION app.ai_reserve(
  p_project_id uuid, p_key uuid, p_task text, p_model_id text, p_prompt_id text, p_prompt_version integer,
  p_minimum integer
) RETURNS TABLE (outcome text, job_id uuid, job_status app.ai_job_status, reserved integer, retry_after integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  c_maximum constant integer := 30000;
  c_stale constant interval := interval '15 minutes';
  v_workspace uuid := app.current_workspace();
  v_period date := app.ai_current_period();
  v_day timestamptz := pg_catalog.timezone('Asia/Kolkata',
    pg_catalog.date_trunc('day', pg_catalog.timezone('Asia/Kolkata', pg_catalog.now())));
  v_settings app.ai_settings%ROWTYPE;
  v_job app.ai_jobs%ROWTYPE;
  v_breaker app.ai_breakers%ROWTYPE;
  v_project_status app.project_status;
  v_stale uuid;
  v_monthly bigint;
  v_topup bigint;
  v_amount integer;
  v_from_monthly integer;
  v_probe boolean := false;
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
      RETURN QUERY SELECT 'key_mismatch'::text, NULL::uuid, NULL::app.ai_job_status, 0, NULL::integer;
    ELSE
      RETURN QUERY SELECT 'duplicate'::text, v_job.id, v_job.status, 0, NULL::integer;
    END IF;
    RETURN;
  END IF;

  SELECT * INTO v_settings FROM app.ai_settings;
  IF NOT v_settings.enabled THEN
    RETURN QUERY SELECT 'disabled'::text, NULL::uuid, NULL::app.ai_job_status, 0, NULL::integer;
    RETURN;
  END IF;
  SELECT p.status INTO v_project_status FROM app.projects p
   WHERE p.id = p_project_id AND p.workspace_id = v_workspace AND p.deleted_at IS NULL;
  IF NOT FOUND OR v_project_status = 'archived' THEN
    RETURN QUERY SELECT CASE WHEN v_project_status = 'archived' THEN 'archived' ELSE 'no_project' END,
      NULL::uuid, NULL::app.ai_job_status, 0, NULL::integer;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.ai_models m WHERE m.model_id = p_model_id) THEN
    RETURN QUERY SELECT 'model_changed'::text, NULL::uuid, NULL::app.ai_job_status, 0, NULL::integer;
    RETURN;
  END IF;

  -- From here one request at a time on the whole platform. Before anything touches a month row (lock order).
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ai_admission', 0));

  SELECT * INTO v_breaker FROM app.ai_breakers b WHERE b.model_id = p_model_id AND b.trips > 0;
  IF FOUND THEN
    IF v_breaker.open_until > pg_catalog.now() THEN
      RETURN QUERY SELECT 'cooling_down'::text, NULL::uuid, NULL::app.ai_job_status, 0,
        GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM v_breaker.open_until - pg_catalog.now()))::integer);
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM app.ai_jobs j WHERE j.id = v_breaker.probe_job_id AND j.status = 'reserved'
                  AND j.created_at > pg_catalog.now() - interval '5 minutes') THEN
      RETURN QUERY SELECT 'cooling_down'::text, NULL::uuid, NULL::app.ai_job_status, 0, 10;
      RETURN;
    END IF;
    v_probe := true;
  END IF;

  FOR v_stale IN
    SELECT j.id FROM app.ai_jobs j
     WHERE j.workspace_id = v_workspace AND j.status = 'reserved' AND j.created_at < pg_catalog.now() - c_stale
     ORDER BY j.period, j.created_at
  LOOP
    PERFORM app.ai_expire_job(v_stale);
  END LOOP;

  -- Failed requests are free for the workspace, not for the platform. The day starts at midnight, India time.
  IF (SELECT COALESCE(pg_catalog.sum(j.cost_micros + j.unconfirmed_cost_micros), 0) FROM app.ai_jobs j
       WHERE j.workspace_id = v_workspace AND j.created_at >= v_day AND j.status IN ('failed', 'expired'))
     >= v_settings.daily_failure_micros THEN
    RETURN QUERY SELECT 'failure_limit'::text, NULL::uuid, NULL::app.ai_job_status, 0,
      GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM v_day + interval '1 day' - pg_catalog.now()))::integer);
    RETURN;
  END IF;

  IF v_settings.monthly_grant > 0 THEN
    INSERT INTO app.ai_credit_ledger (workspace_id, entry_type, bucket, period, amount, idempotency_key)
    VALUES (v_workspace, 'grant', 'monthly', v_period, v_settings.monthly_grant, 'grant:' || v_period)
    ON CONFLICT (workspace_id, idempotency_key) DO NOTHING;
  END IF;
  SELECT a.monthly, a.topup INTO v_monthly, v_topup FROM app.ai_available(v_workspace) a;
  v_amount := LEAST(c_maximum, v_monthly + v_topup);
  IF v_amount < p_minimum THEN
    RETURN QUERY SELECT 'insufficient'::text, NULL::uuid, NULL::app.ai_job_status, 0, NULL::integer;
    RETURN;
  END IF;

  -- The next place goes to the workspace with the fewest running requests, then to the one that has waited longest.
  -- `turn` counts a workspace's waiting requests on top of its running ones, so it cannot fill the places at once.
  INSERT INTO app.ai_queue (workspace_id, request_key) VALUES (v_workspace, p_key)
  ON CONFLICT (workspace_id, request_key) DO UPDATE SET seen_at = pg_catalog.now();
  DELETE FROM app.ai_queue q WHERE q.seen_at < pg_catalog.now() - interval '1 minute';
  IF NOT EXISTS (
    SELECT 1 FROM (
      SELECT t.workspace_id, t.request_key,
             pg_catalog.row_number() OVER (ORDER BY t.turn, t.created_at, t.id) AS place
        FROM (SELECT q.id, q.workspace_id, q.request_key, q.created_at,
                     COALESCE(r.running, 0)
                       + pg_catalog.row_number() OVER (PARTITION BY q.workspace_id ORDER BY q.created_at, q.id) AS turn
                FROM app.ai_queue q LEFT JOIN app.ai_running() r ON r.workspace_id = q.workspace_id
               WHERE q.seen_at > pg_catalog.now() - interval '5 seconds') t
       WHERE t.turn <= v_settings.max_running_per_workspace) n
     WHERE n.workspace_id = v_workspace AND n.request_key = p_key
       AND n.place <= v_settings.max_running - (SELECT COALESCE(pg_catalog.sum(r.running), 0) FROM app.ai_running() r)
  ) THEN
    RETURN QUERY SELECT 'wait'::text, NULL::uuid, NULL::app.ai_job_status, 0, 10;
    RETURN;
  END IF;
  DELETE FROM app.ai_queue q WHERE q.workspace_id = v_workspace AND q.request_key = p_key;

  INSERT INTO app.ai_platform_months (period) VALUES (v_period) ON CONFLICT (period) DO NOTHING;
  UPDATE app.ai_platform_months m SET reserved_micros = m.reserved_micros + v_amount::bigint * 10
   WHERE m.period = v_period
     AND m.spent_micros + m.reserved_micros + v_amount::bigint * 10 <= v_settings.monthly_cap_micros;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'platform_limit'::text, NULL::uuid, NULL::app.ai_job_status, 0, NULL::integer;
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
  IF v_probe THEN
    UPDATE app.ai_breakers SET probe_job_id = v_job.id, updated_at = pg_catalog.now() WHERE model_id = p_model_id;
  END IF;
  RETURN QUERY SELECT 'reserved'::text, v_job.id, v_job.status, v_amount, NULL::integer;
END
$$;

-- As in p4_s2_ai_credits; the result of the request also tells how the provider is doing. `paused`: this one started a
-- pause. A timeout counts only on the first call: later ones can be the fault of the request.
DROP FUNCTION app.ai_settle(uuid, text, bigint, bigint, integer, integer, integer, integer, integer);
CREATE FUNCTION app.ai_settle(
  p_job_id uuid, p_failure_code text, p_cost_micros bigint, p_unconfirmed_micros bigint, p_input integer,
  p_cache_write integer, p_cache_read integer, p_output integer, p_attempts integer,
  p_retry_after integer DEFAULT NULL
) RETURNS TABLE (changed boolean, job_status app.ai_job_status, charged integer, paused boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := app.current_workspace();
  v_reserved integer;
  v_model_id text;
  v_changed boolean;
  v_paused boolean := false;
  v_verdict text := CASE
    WHEN p_failure_code IN ('rate-limited', 'provider-unavailable') THEN 'down'
    WHEN p_failure_code = 'timeout' AND p_attempts <= 1 THEN 'down'
    WHEN p_failure_code = 'provider-rejected' THEN 'blocked'
    WHEN p_failure_code IS NULL OR p_failure_code IN ('invalid-answer', 'refused', 'answer-too-long') THEN 'up'
  END;
BEGIN
  SELECT j.reserved, j.model_id INTO v_reserved, v_model_id FROM app.ai_jobs j
   WHERE j.id = p_job_id AND j.workspace_id = v_workspace AND j.user_id = app.current_actor_user();
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM app.ai_lock_workspace(v_workspace);
  v_changed := app.ai_close_job(p_job_id,
    CASE WHEN p_failure_code IS NULL THEN 'succeeded' ELSE 'failed' END::app.ai_job_status,
    CASE WHEN p_failure_code IS NULL THEN LEAST((p_cost_micros + 9) / 10, v_reserved)::integer ELSE 0 END,
    p_cost_micros, p_unconfirmed_micros, p_input, p_cache_write, p_cache_read, p_output, p_attempts, p_failure_code);
  IF v_changed AND v_verdict IS NOT NULL THEN
    v_paused := app.ai_track_provider(v_model_id, p_job_id, v_verdict, p_retry_after);
  END IF;
  RETURN QUERY SELECT v_changed, j.status, j.charged, v_paused FROM app.ai_jobs j WHERE j.id = p_job_id;
END
$$;

-- ------------------------------------------------------------------------------------------- admin console (app_admin)
-- One row per model: what runs now, what waits on the whole platform, and the pause of the model.
CREATE FUNCTION app.admin_get_ai_activity(p_user_id uuid, p_session_id uuid)
RETURNS TABLE (tier text, model_id text, running bigint, max_running integer, waiting bigint, failures integer,
               trips integer, open_until timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  RETURN QUERY
    SELECT m.tier, m.model_id,
           (SELECT pg_catalog.count(*) FROM app.ai_jobs j
             WHERE j.model_id = m.model_id AND j.status = 'reserved'
               AND j.created_at > pg_catalog.now() - interval '5 minutes'),
           s.max_running,
           (SELECT pg_catalog.count(*) FROM app.ai_queue q WHERE q.seen_at > pg_catalog.now() - interval '5 seconds'),
           COALESCE(b.failures, 0), COALESCE(b.trips, 0), b.open_until
      FROM app.ai_models m CROSS JOIN app.ai_settings s
      LEFT JOIN app.ai_breakers b ON b.model_id = m.model_id
     ORDER BY m.tier;
END
$$;

-- ------------------------------------------------------------------------------------------- privileges and ownership
REVOKE ALL ON FUNCTION app.ai_running(), app.ai_track_provider(text, uuid, text, integer), app.ai_request_limits(),
  app.ai_reserve(uuid, uuid, text, text, text, integer, integer),
  app.ai_settle(uuid, text, bigint, bigint, integer, integer, integer, integer, integer, integer),
  app.admin_get_ai_activity(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_request_limits(), app.ai_reserve(uuid, uuid, text, text, text, integer, integer),
  app.ai_settle(uuid, text, bigint, bigint, integer, integer, integer, integer, integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.admin_get_ai_activity(uuid, uuid) TO app_admin;

GRANT CREATE ON SCHEMA "app" TO svc_definer;
ALTER FUNCTION app.ai_running() OWNER TO svc_definer;
ALTER FUNCTION app.ai_track_provider(text, uuid, text, integer) OWNER TO svc_definer;
ALTER FUNCTION app.ai_request_limits() OWNER TO svc_definer;
ALTER FUNCTION app.ai_reserve(uuid, uuid, text, text, text, integer, integer) OWNER TO svc_definer;
ALTER FUNCTION app.ai_settle(uuid, text, bigint, bigint, integer, integer, integer, integer, integer, integer) OWNER TO svc_definer;
ALTER FUNCTION app.admin_get_ai_activity(uuid, uuid) OWNER TO svc_definer;
REVOKE CREATE ON SCHEMA "app" FROM svc_definer;
