-- P4 S7 (FR-AI-11, FR-ADM-04): AI usage and cost for the admin console. Applied as `migrator` after
-- 20261227120000_p4_s3_ai_limits. Forward-only and additive: three read functions, two indexes and one narrow read right.
-- The version before it ignores them, so it can be applied before the merge.
--
-- A request belongs to the month it was made in (ai_jobs.period, India time), like the platform cap. The cost of a month
-- is cost + unconfirmed cost, which is what app.ai_platform_months counts.

-- Both dashboards ask for one month; the workspace page also gives the workspace.
CREATE INDEX "ai_jobs_period_workspace_id_idx" ON "app"."ai_jobs" ("period", "workspace_id");
CREATE INDEX "job_dead_letters_created_at_idx" ON "app"."job_dead_letters" ("created_at");

-- The console counts failed jobs. It never needs the error text, the target or the workspace, so svc_definer cannot
-- read them.
GRANT SELECT ("function_id", "created_at") ON "app"."job_dead_letters" TO svc_definer;
CREATE POLICY "definer_select" ON "app"."job_dead_letters" FOR SELECT TO svc_definer USING (true);

-- One month in groups the console adds up: per model, task and result. Totals only, so it is not audited (like the
-- settings and the activity next to it).
CREATE FUNCTION app.admin_get_ai_usage(p_user_id uuid, p_session_id uuid, p_period date)
RETURNS TABLE (model_id text, task text, status app.ai_job_status, failure_code text, requests bigint, charged bigint,
               cost_micros bigint, unconfirmed_cost_micros bigint, input_tokens bigint, cache_write_tokens bigint,
               cache_read_tokens bigint, output_tokens bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  IF p_period IS NULL OR EXTRACT(day FROM p_period) <> 1 THEN
    RAISE EXCEPTION 'the first day of a month is required' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT j.model_id, j.task, j.status, j.failure_code, pg_catalog.count(*), pg_catalog.sum(j.charged)::bigint,
           pg_catalog.sum(j.cost_micros)::bigint, pg_catalog.sum(j.unconfirmed_cost_micros)::bigint,
           pg_catalog.sum(j.input_tokens)::bigint, pg_catalog.sum(j.cache_write_tokens)::bigint,
           pg_catalog.sum(j.cache_read_tokens)::bigint, pg_catalog.sum(j.output_tokens)::bigint
      FROM app.ai_jobs j
     WHERE j.period = p_period
     GROUP BY j.model_id, j.task, j.status, j.failure_code
     ORDER BY j.model_id, j.task, j.status, j.failure_code;
END
$$;

-- The workspaces of one month, highest cost first. Names workspaces, so every call is audited (once, without a
-- workspace: it is a view of the platform).
CREATE FUNCTION app.admin_list_ai_usage(
  p_user_id uuid, p_session_id uuid, p_period date, p_offset integer, p_limit integer, p_correlation_id text
) RETURNS TABLE (workspace_id uuid, name text, slug text, requests bigint, failed bigint, charged bigint,
                 cost_micros bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_offset integer := LEAST(GREATEST(COALESCE(p_offset, 0), 0), 100000);
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  IF p_period IS NULL OR EXTRACT(day FROM p_period) <> 1 THEN
    RAISE EXCEPTION 'the first day of a month is required' USING ERRCODE = '22023';
  END IF;
  PERFORM app.admin_audit(p_user_id, NULL, 'admin.ai_usage.viewed', NULL, NULL, 'success', p_correlation_id,
    pg_catalog.jsonb_build_object('month', pg_catalog.to_char(p_period, 'YYYY-MM'), 'offset', v_offset));
  RETURN QUERY
    SELECT u.workspace_id, w.name, w.slug, u.requests, u.failed, u.charged, u.cost
      FROM (SELECT j.workspace_id, pg_catalog.count(*) AS requests,
                   pg_catalog.count(*) FILTER (WHERE j.status IN ('failed', 'expired')) AS failed,
                   pg_catalog.sum(j.charged)::bigint AS charged,
                   pg_catalog.sum(j.cost_micros + j.unconfirmed_cost_micros)::bigint AS cost
              FROM app.ai_jobs j
             WHERE j.period = p_period
             GROUP BY j.workspace_id
             ORDER BY 5 DESC, 2 DESC, 1
             LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 101) OFFSET v_offset) u
      JOIN app.workspaces w ON w.id = u.workspace_id
     ORDER BY u.cost DESC, u.requests DESC, u.workspace_id;
END
$$;

-- Background jobs that gave up in the last 7 days, per function.
CREATE FUNCTION app.admin_get_job_failures(p_user_id uuid, p_session_id uuid)
RETURNS TABLE (function_id text, failures bigint, last_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  RETURN QUERY
    SELECT d.function_id, pg_catalog.count(*), pg_catalog.max(d.created_at)
      FROM app.job_dead_letters d
     WHERE d.created_at > pg_catalog.now() - interval '7 days'
     GROUP BY d.function_id
     ORDER BY 2 DESC, 1
     LIMIT 50;
END
$$;

REVOKE ALL ON FUNCTION app.admin_get_ai_usage(uuid, uuid, date),
  app.admin_list_ai_usage(uuid, uuid, date, integer, integer, text), app.admin_get_job_failures(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_get_ai_usage(uuid, uuid, date),
  app.admin_list_ai_usage(uuid, uuid, date, integer, integer, text), app.admin_get_job_failures(uuid, uuid) TO app_admin;
GRANT CREATE ON SCHEMA "app" TO svc_definer;
ALTER FUNCTION app.admin_get_ai_usage(uuid, uuid, date) OWNER TO svc_definer;
ALTER FUNCTION app.admin_list_ai_usage(uuid, uuid, date, integer, integer, text) OWNER TO svc_definer;
ALTER FUNCTION app.admin_get_job_failures(uuid, uuid) OWNER TO svc_definer;
REVOKE CREATE ON SCHEMA "app" FROM svc_definer;
