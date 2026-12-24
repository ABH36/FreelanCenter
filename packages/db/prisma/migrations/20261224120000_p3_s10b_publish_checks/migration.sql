-- P3 S10b (FR-ABU-02; plan approved by the Owner 2026-12-23): publish-time anti-phishing checks.
--
-- Three functions for members of the current workspace (app_user; definer, because the rows they touch are not
-- tenant data):
--   * app.file_system_abuse_report  files the platform's own report about a project of this workspace (a blocked
--                                   brand name or a flagged link), once while one is open;
--   * app.brand_review_cleared      whether a platform admin dismissed such a report for the project (the brand
--                                   check then lets Live publishing through);
--   * app.new_account_live_publish_allowed  whether the acting account, if under 24 hours old, has published to
--                                   Live fewer than 3 times (across every workspace it belongs to).
-- No table changes.

GRANT SELECT (created_by) ON "app"."site_versions" TO svc_definer;

-- Files a system report about a project of the current workspace; returns true when it filed one, false when an
-- open system report of that category already exists. The caller must be a member of the workspace.
CREATE FUNCTION app.file_system_abuse_report(p_project_id uuid, p_category app.abuse_category, p_details text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_workspace uuid := app.current_workspace();
  v_details text := pg_catalog.btrim(COALESCE(p_details, ''));
  v_host text;
BEGIN
  IF v_workspace IS NULL OR app.current_member_role() IS NULL THEN
    RAISE EXCEPTION 'not a member of the current workspace' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.projects p WHERE p.id = p_project_id AND p.workspace_id = v_workspace
                   AND p.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'project not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_category IS NULL OR pg_catalog.char_length(v_details) NOT BETWEEN 10 AND 2000 THEN
    RAISE EXCEPTION 'a category and 10 to 2000 characters of detail are required' USING ERRCODE = '22023';
  END IF;
  -- One open system report per project and category: repeated attempts do not flood the queue.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('abuse_system:' || p_project_id::text, 0));
  IF EXISTS (SELECT 1 FROM app.abuse_reports r
              WHERE r.reported_project_id = p_project_id AND r.source = 'system' AND r.status = 'open'
                AND r.category = p_category) THEN
    RETURN false;
  END IF;
  SELECT d.hostname INTO v_host FROM app.domains d
   WHERE d.workspace_id = v_workspace AND d.project_id = p_project_id AND d.deleted_at IS NULL
   ORDER BY d.hostname LIMIT 1;
  INSERT INTO app.abuse_reports (hostname, page_path, reported_workspace_id, reported_project_id, category, details,
                                 source)
  VALUES (COALESCE(v_host, 'no-address.invalid'), '/', v_workspace, p_project_id, p_category, v_details, 'system');
  RETURN true;
END
$$;

-- True when a platform admin dismissed a system phishing report about this project of the current workspace:
-- the brand-name check was reviewed and cleared.
CREATE FUNCTION app.brand_review_cleared(p_project_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF app.current_workspace() IS NULL OR app.current_member_role() IS NULL THEN
    RAISE EXCEPTION 'not a member of the current workspace' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM app.abuse_reports r
     WHERE r.reported_project_id = p_project_id AND r.reported_workspace_id = app.current_workspace()
       AND r.source = 'system' AND r.category = 'phishing' AND r.status = 'dismissed'
  );
END
$$;

-- False while the acting account is under 24 hours old and has already published to Live 3 times (any workspace).
CREATE FUNCTION app.new_account_live_publish_allowed() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := app.current_actor_user();
  v_created timestamptz;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'no acting user' USING ERRCODE = '42501';
  END IF;
  SELECT u.created_at INTO v_created FROM identity.users u WHERE u.id = v_actor;
  IF v_created IS NULL THEN
    RETURN false;
  END IF;
  IF v_created <= pg_catalog.now() - interval '24 hours' THEN
    RETURN true;
  END IF;
  RETURN (SELECT pg_catalog.count(*) FROM app.site_versions v
           WHERE v.created_by = v_actor AND v.kind = 'live'
             AND v.created_at > pg_catalog.now() - interval '24 hours') < 3;
END
$$;

REVOKE ALL ON FUNCTION app.file_system_abuse_report(uuid, app.abuse_category, text),
  app.brand_review_cleared(uuid), app.new_account_live_publish_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.file_system_abuse_report(uuid, app.abuse_category, text),
  app.brand_review_cleared(uuid), app.new_account_live_publish_allowed() TO app_user;

GRANT CREATE ON SCHEMA "app" TO svc_definer;
ALTER FUNCTION app.file_system_abuse_report(uuid, app.abuse_category, text) OWNER TO svc_definer;
ALTER FUNCTION app.brand_review_cleared(uuid) OWNER TO svc_definer;
ALTER FUNCTION app.new_account_live_publish_allowed() OWNER TO svc_definer;
REVOKE CREATE ON SCHEMA "app" FROM svc_definer;
