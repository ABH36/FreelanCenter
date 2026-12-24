-- P3 S10c (FR-ABU-02 follow-up; plan approved by the Owner 2026-12-24): the brand-name review as a state the
-- editor can show. The S10b production check found that the Publish panel disables "Publish to Live" on a blocking
-- check, so the review request never reached the server; the panel now asks for the review explicitly and needs to
-- know where it stands.
--
-- app.brand_review_state(project) for members of the current workspace (app_user; definer, because the reports are
-- not tenant data). It returns one word and nothing about the report itself:
--   'cleared'  a platform admin dismissed a system phishing report about the project (Live may go ahead);
--   'pending'  a system phishing report about it is open (waiting for the platform team);
--   'held'     a platform admin actioned one and none is open (the platform team did not clear it);
--   'none'     no system phishing report about it.
-- It also corrects the audit metadata of app.admin_list_abuse_reports (below). No table changes.

CREATE FUNCTION app.brand_review_state(p_project_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_workspace uuid := app.current_workspace();
BEGIN
  IF v_workspace IS NULL OR app.current_member_role() IS NULL THEN
    RAISE EXCEPTION 'not a member of the current workspace' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT CASE
             WHEN pg_catalog.bool_or(r.status = 'dismissed') THEN 'cleared'
             WHEN pg_catalog.bool_or(r.status = 'open') THEN 'pending'
             WHEN pg_catalog.bool_or(r.status = 'actioned') THEN 'held'
           END
      FROM app.abuse_reports r
     WHERE r.reported_project_id = p_project_id AND r.reported_workspace_id = v_workspace
       AND r.source = 'system' AND r.category = 'phishing'
  ), 'none');
END
$$;

REVOKE ALL ON FUNCTION app.brand_review_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.brand_review_state(uuid) TO app_user;

GRANT CREATE ON SCHEMA "app" TO svc_definer;
ALTER FUNCTION app.brand_review_state(uuid) OWNER TO svc_definer;
REVOKE CREATE ON SCHEMA "app" FROM svc_definer;

-- The admin queue's "All" filter is audited as status "all" (it was recorded as null; production check 2026-12-24).
-- Same function, same signature, owner and grants; only the audit metadata changes. Replaced as its owner.
GRANT CREATE ON SCHEMA "app" TO svc_definer;
SET ROLE svc_definer;
CREATE OR REPLACE FUNCTION app.admin_list_abuse_reports(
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
    pg_catalog.jsonb_build_object('status', COALESCE(p_status::text, 'all')));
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
RESET ROLE;
REVOKE CREATE ON SCHEMA "app" FROM svc_definer;
