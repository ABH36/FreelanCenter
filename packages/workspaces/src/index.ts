/**
 * @platform/workspaces - workspaces, membership, invitations (P1 S5), projects and their lifecycle, the audit
 * viewer, notifications and the outbox (P1 S6), the host-cache invalidation job (P1 S7), the admin console (P1 S8);
 * modules 01/02/03/09/12. Server-only. Every exported command authorizes with `@platform/auth/rbac` before
 * touching data; the admin service is authorized by the app_admin definer functions.
 */
export const PACKAGE_NAME = '@platform/workspaces' as const;

export {
  ABUSE_REPORT_SLA_HOURS,
  ADMIN_PAGE_SIZE,
  ADMIN_REASON,
  type AdminPrincipal,
  type AdminService,
  type AdminServiceDeps,
  type Page,
  type TotpVerifier,
  createAdminService,
  AI_MAX_CAP_USD,
  AI_MAX_TOPUP,
} from './admin';

export {
  AUDIT_EXPORT_MAX_ROWS,
  AUDIT_PAGE_SIZE,
  type AuditEntryRow,
  type AuditFilters,
  type AuditService,
  createAuditService,
  csvCell,
  parseAuditFilters,
  toCsv,
} from './audit';
export { INVITATION_MAIL_KIND, type DeliveryDeps, createInvitationEmailHandler } from './delivery';
export { type HostCacheDeps, createHostCacheInvalidationHandler } from './host-cache';
export { LAST_OWNER_SQLSTATE, WorkspaceError, type WorkspaceErrorCode, isWorkspaceError } from './errors';
export {
  PROJECT_STATUSES,
  PROJECT_TRANSITIONS,
  type ProjectStatus,
  STATUS_LABEL,
  type Transition,
  findTransition,
  isProjectStatus,
  transitionsFrom,
} from './lifecycle';
export {
  type InvitationMail,
  type NotificationMail,
  renderInvitationMail,
  renderNotificationMail,
} from './mail';
export {
  NOTIFICATION_MAIL_KIND,
  type NotificationDeliveryDeps,
  createNotificationEmailHandler,
} from './notification-delivery';
export {
  CATEGORY_NAMES,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_PAGE_SIZE,
  type NotificationCategory,
  type NotificationRow,
  type NotificationService,
  type Preferences,
  categoryOf,
  createNotificationService,
  emailWanted,
} from './notifications';
export { PROJECT_CATEGORIES, type ProjectCategory, siteCategory, siteCategoryLabel } from './categories';
export { OUTBOX_EVENTS, type Outbox, type OutboxDeps, SWEEP_BATCH, createOutbox } from './outbox';
export {
  PROJECT_LIMITS,
  type ProjectAuditAction,
  type ProjectDetail,
  type ProjectFilters,
  type ProjectListItem,
  type ProjectService,
  type ProjectServiceDeps,
  type StatusFilter,
  createProjectService,
  likePattern,
  parseStatusFilter,
} from './projects';
export {
  type AcceptOutcome,
  type AuditAction,
  INVITATION_TTL_MS,
  type InvitationRow,
  LIMITS,
  type MemberRow,
  type WorkspaceContext,
  type WorkspaceService,
  type WorkspaceServiceDeps,
  type WorkspaceSummary,
  createWorkspaceService,
} from './service';
export { RESERVED_SLUGS, SLUG_PATTERN, type SlugProblem, slugProblem, slugify, subdomainLabel } from './slug';
export {
  type InvitationKey,
  deriveInvitationKey,
  hashInvitationToken,
  invitationToken,
  isWellFormedToken,
} from './token';

export {
  type CatalogEntry,
  PREVIEW_DAYS,
  type PreviewLink,
  type PreviewSettings,
  TEMPLATE_LIMITS,
  type TemplateService,
  createTemplateService,
  previewSettingsFromEnv,
} from './templates';
export {
  BUILDER_LIMITS,
  type BuilderService,
  type BuilderServiceDeps,
  type DraftView,
  type LockState,
  type RestoreOperation,
  applyRestore,
  createBuilderService,
  inverseFor,
  touchedParts,
} from './builder';
// P3 S6: the asset library (FR-BLD-05, ADR-009).
export {
  ASSET_LIMITS,
  type AssetService,
  type AssetServiceDeps,
  type AssetView,
  REJECT_MESSAGES,
  type RenderAssets,
  assetIdsIn,
  createAssetService,
  uploadKey,
  variantKey,
} from './assets';
export {
  ACCEPTED_IMAGE_TYPES,
  CROP_ASPECTS,
  type CropAspect,
  IMAGE_LIMITS,
  IMAGE_WIDTHS,
  type ImageWidth,
  processImage,
  sniffImageType,
} from './image';
export {
  PREFLIGHT_LIMITS,
  type PreflightCheck,
  type PreflightLevel,
  type PreflightResult,
  type PreflightRule,
  type PublishKind,
  runPreflight,
  type BrandReviewState,
} from './preflight';
export {
  PUBLISH_LIMITS,
  type HistoryVersion,
  type RollbackResult,
  type StoredVersion,
  type VersionComparison,
  type VersionHistory,
  type PublishResult,
  type PublishingService,
  type PublishingServiceDeps,
  type PublishingStatus,
  type StagingLinkSettings,
  type StagingLinkView,
  type VersionAssets,
  type VersionSummary,
  canonicalJson,
  createPublishingService,
  stagingLinkUrl,
  stagingSettingsFromEnv,
  versionChecksum,
} from './publishing';
export {
  type ProjectFeedback,
  REVIEW_LIMITS,
  type ReviewApprovalView,
  type ReviewCommentView,
  type ReviewReply,
  type ReviewService,
  createReviewService,
} from './review';
export {
  DIFF_LIMITS,
  type DiffArea,
  type DiffChange,
  type DiffEntry,
  type VersionDiff,
  diffConfigs,
} from './version-diff';
export {
  AI_MAX_RESERVATION,
  type AiCreditsView,
  type AiJobStatus,
  type AiService,
  type AiServiceDeps,
  type AiUsageView,
  type SiteEditRequest,
  createAiService,
} from './ai';
export { type AiUserLimiter, createAiUserLimiter } from './ai-limits';
export { type AiCostSummary, type UsageCount, aiMonths } from './ai-usage';
export { type AiReconciliation, createAiReconciler } from './ai-reconcile';
