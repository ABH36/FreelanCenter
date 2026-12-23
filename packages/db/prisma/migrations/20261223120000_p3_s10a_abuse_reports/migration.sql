-- P3 S10a (FR-ABU-01; plan approved by the Owner 2026-12-23): abuse reports.
--
-- A "Report abuse" link on every hosted site leads to a platform form; the sites app files the report through
-- app.submit_abuse_report (app_public). Platform admins list and resolve reports through two console functions
-- (app_admin, step-up required, audited). No tenant role and no visitor reads the table: RLS is forced and only the
-- definer role has policies. It is a platform table, not tenant data: the reported workspace and project are named
-- `reported_*` (never `workspace_id`, which marks tenant tables for every isolation check) and carry no foreign keys,
-- so a report outlives a deleted workspace (its evidence stays).

CREATE TYPE "app"."abuse_category" AS ENUM ('phishing', 'malware', 'scam', 'copyright', 'other');
CREATE TYPE "app"."abuse_status" AS ENUM ('open', 'dismissed', 'actioned');

CREATE TABLE "app"."abuse_reports" (
    "id" UUID NOT NULL DEFAULT app.uuid_generate_v7(),
    "hostname" TEXT NOT NULL,
    "page_path" TEXT NOT NULL,
    "reported_workspace_id" UUID,
    "reported_project_id" UUID,
    "category" "app"."abuse_category" NOT NULL,
    "details" TEXT NOT NULL,
    "reporter_email" TEXT,
    "ip_hash" TEXT,
    "source" TEXT NOT NULL DEFAULT 'visitor',
    "status" "app"."abuse_status" NOT NULL DEFAULT 'open',
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "resolution_note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abuse_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "abuse_reports_hostname_check" CHECK (pg_catalog.char_length("hostname") BETWEEN 1 AND 253),
    CONSTRAINT "abuse_reports_page_path_check" CHECK (pg_catalog.char_length("page_path") BETWEEN 1 AND 300),
    CONSTRAINT "abuse_reports_details_check" CHECK (pg_catalog.char_length("details") BETWEEN 10 AND 2000),
    CONSTRAINT "abuse_reports_reporter_email_check"
      CHECK ("reporter_email" IS NULL OR pg_catalog.char_length("reporter_email") BETWEEN 3 AND 254),
    CONSTRAINT "abuse_reports_ip_hash_check" CHECK ("ip_hash" IS NULL OR "ip_hash" ~ '^[0-9a-f]{32}$'),
    CONSTRAINT "abuse_reports_source_check" CHECK ("source" IN ('visitor', 'system')),
    -- Open, or resolved by someone with a reason; never half of each.
    CONSTRAINT "abuse_reports_resolution_check" CHECK (
      ("status" = 'open' AND "resolved_by" IS NULL AND "resolved_at" IS NULL AND "resolution_note" IS NULL)
      OR ("status" <> 'open' AND "resolved_by" IS NOT NULL AND "resolved_at" IS NOT NULL
          AND pg_catalog.char_length(pg_catalog.btrim("resolution_note")) BETWEEN 3 AND 500)
    )
);
CREATE INDEX "abuse_reports_status_created_at_idx" ON "app"."abuse_reports"("status", "created_at" DESC);
CREATE INDEX "abuse_reports_hostname_created_at_idx" ON "app"."abuse_reports"("hostname", "created_at" DESC);

ALTER TABLE "app"."abuse_reports" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
-- Only the definer role (the functions below run as it) has policies; every application role sees nothing.
CREATE POLICY definer_select ON "app"."abuse_reports" FOR SELECT TO svc_definer USING (true);
CREATE POLICY definer_insert ON "app"."abuse_reports" FOR INSERT TO svc_definer WITH CHECK (true);
CREATE POLICY definer_update ON "app"."abuse_reports" FOR UPDATE TO svc_definer USING (true) WITH CHECK (true);
GRANT SELECT ON "app"."abuse_reports" TO svc_definer;
GRANT INSERT (hostname, page_path, reported_workspace_id, reported_project_id, category, details, reporter_email,
  ip_hash, source)
  ON "app"."abuse_reports" TO svc_definer;
GRANT UPDATE (status, resolved_by, resolved_at, resolution_note) ON "app"."abuse_reports" TO svc_definer;
-- The definer reads the host table to attach a report to its workspace and project.
GRANT SELECT (hostname, workspace_id, project_id) ON "app"."domains" TO svc_definer;

-- ------------------------------------------------------------------------------------------- visitor (app_public)
-- Files a report for a host the platform serves. Returns 'ok', 'invalid' (input outside the limits) or 'limited'
-- (more than 30 reports for the host in the last hour: the database cap behind the app's own rate limits, so a
-- failed cache never opens the door). The host is attached to its project when the platform knows it.
CREATE FUNCTION app.submit_abuse_report(
  p_hostname text, p_page_path text, p_category app.abuse_category, p_details text, p_reporter_email text,
  p_ip_hash text
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_host text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_hostname, '')));
  v_path text := pg_catalog.btrim(COALESCE(p_page_path, ''));
  v_details text := pg_catalog.btrim(COALESCE(p_details, ''));
  v_email text := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_reporter_email, ''))), '');
  v_workspace uuid;
  v_project uuid;
BEGIN
  IF pg_catalog.char_length(v_host) NOT BETWEEN 1 AND 253 OR v_host !~ '^[a-z0-9.-]+$'
     OR pg_catalog.char_length(v_path) NOT BETWEEN 1 AND 300 OR pg_catalog.left(v_path, 1) <> '/'
     OR pg_catalog.char_length(v_details) NOT BETWEEN 10 AND 2000
     OR (v_email IS NOT NULL AND (pg_catalog.char_length(v_email) > 254 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'))
     OR (p_ip_hash IS NOT NULL AND p_ip_hash !~ '^[0-9a-f]{32}$') THEN
    RETURN 'invalid';
  END IF;
  -- One host is serialised here, so the cap holds under concurrent posts.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('abuse_reports:' || v_host, 0));
  IF (SELECT pg_catalog.count(*) FROM app.abuse_reports r
       WHERE r.hostname = v_host AND r.created_at > pg_catalog.now() - interval '1 hour') >= 30 THEN
    RETURN 'limited';
  END IF;
  SELECT d.workspace_id, d.project_id INTO v_workspace, v_project
    FROM app.domains d WHERE d.hostname = v_host;
  INSERT INTO app.abuse_reports (hostname, page_path, reported_workspace_id, reported_project_id, category, details,
                                 reporter_email, ip_hash, source)
  VALUES (v_host, v_path, v_workspace, v_project, p_category, v_details, v_email, p_ip_hash, 'visitor');
  RETURN 'ok';
END
$$;
REVOKE ALL ON FUNCTION app.submit_abuse_report(text, text, app.abuse_category, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_abuse_report(text, text, app.abuse_category, text, text, text) TO app_public;

-- ------------------------------------------------------------------------------------------- admin console
-- The queue, newest first, filtered by status (NULL = all). Reporter addresses are masked; ids and hosts only, no
-- site content. Each listing is audited.
CREATE FUNCTION app.admin_list_abuse_reports(
  p_user_id uuid, p_session_id uuid, p_status app.abuse_status, p_before uuid, p_limit integer,
  p_correlation_id text
)
RETURNS TABLE (id uuid, hostname text, page_path text, workspace_id uuid, workspace_slug text, project_id uuid,
               category app.abuse_category, details text, reporter_email_masked text, source text,
               status app.abuse_status, resolved_by uuid, resolved_at timestamptz, resolution_note text,
               created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  PERFORM app.admin_audit(p_user_id, NULL, 'admin.abuse_reports.listed', NULL, NULL, 'success', p_correlation_id,
    pg_catalog.jsonb_build_object('status', p_status));
  RETURN QUERY
    SELECT r.id, r.hostname, r.page_path, r.reported_workspace_id, w.slug, r.reported_project_id, r.category, r.details,
           CASE WHEN r.reporter_email IS NULL THEN NULL ELSE app.mask_email(r.reporter_email) END,
           r.source, r.status, r.resolved_by, r.resolved_at, r.resolution_note, r.created_at
      FROM app.abuse_reports r
      LEFT JOIN app.workspaces w ON w.id = r.reported_workspace_id
     WHERE (p_status IS NULL OR r.status = p_status)
       AND (p_before IS NULL OR r.id < p_before)
     ORDER BY r.id DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
END
$$;

-- Closes an open report as dismissed or actioned, with a reason; audited against the report's workspace. Returns
-- false when the report was already closed (a second admin, a retried request).
CREATE FUNCTION app.admin_resolve_abuse_report(
  p_user_id uuid, p_session_id uuid, p_report_id uuid, p_status app.abuse_status, p_note text,
  p_correlation_id text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_workspace uuid;
  v_status app.abuse_status;
BEGIN
  PERFORM app.admin_require(p_user_id, p_session_id);
  IF p_status IS NULL OR p_status = 'open' THEN
    RAISE EXCEPTION 'a report is closed as dismissed or actioned' USING ERRCODE = '22023';
  END IF;
  IF p_note IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_note)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'a reason of 3 to 500 characters is required' USING ERRCODE = '22023';
  END IF;
  SELECT r.reported_workspace_id, r.status INTO v_workspace, v_status
    FROM app.abuse_reports r WHERE r.id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'report not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_status <> 'open' THEN
    RETURN false;
  END IF;
  UPDATE app.abuse_reports
     SET status = p_status, resolved_by = p_user_id, resolved_at = pg_catalog.now(),
         resolution_note = pg_catalog.btrim(p_note)
   WHERE id = p_report_id;
  PERFORM app.admin_audit(p_user_id, v_workspace, 'admin.abuse_report.resolved', 'abuse_report', p_report_id::text,
    'success', p_correlation_id, pg_catalog.jsonb_build_object('status', p_status, 'reason', pg_catalog.btrim(p_note)));
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION app.admin_list_abuse_reports(uuid, uuid, app.abuse_status, uuid, integer, text),
  app.admin_resolve_abuse_report(uuid, uuid, uuid, app.abuse_status, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_list_abuse_reports(uuid, uuid, app.abuse_status, uuid, integer, text),
  app.admin_resolve_abuse_report(uuid, uuid, uuid, app.abuse_status, text, text) TO app_admin;

-- The definer runs the admin helpers inside these functions, as their other console functions do.
GRANT CREATE ON SCHEMA "app" TO svc_definer;
ALTER FUNCTION app.submit_abuse_report(text, text, app.abuse_category, text, text, text) OWNER TO svc_definer;
ALTER FUNCTION app.admin_list_abuse_reports(uuid, uuid, app.abuse_status, uuid, integer, text) OWNER TO svc_definer;
ALTER FUNCTION app.admin_resolve_abuse_report(uuid, uuid, uuid, app.abuse_status, text, text) OWNER TO svc_definer;
REVOKE CREATE ON SCHEMA "app" FROM svc_definer;
