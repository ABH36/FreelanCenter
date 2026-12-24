/**
 * @platform/providers
 * Provider interfaces and adapters: domain, payment, email, storage, WhatsApp.
 * Email lands in P1 S4 (auth mail); the others land in Phases 3-7.
 */
export const PACKAGE_NAME = '@platform/providers' as const;

export {
  type CaptureEmailProvider,
  type EmailMessage,
  type EmailProvider,
  type ResendOptions,
  EmailSendError,
  createCaptureProvider,
  createResendProvider,
} from './email';
export {
  type KeyValueConfig,
  type KeyValueStore,
  type MemoryKeyValueStore,
  type UpstashOptions,
  KeyValueError,
  createKeyValueStore,
  createMemoryStore,
  createUpstashStore,
  loadKeyValueConfig,
} from './kv';
export {
  type MemoryObjectStorage,
  type ObjectStorage,
  type ObjectStorageConfig,
  type SignedUpload,
  ObjectTooLargeError,
  StorageError,
  createMemoryStorage,
  createS3Storage,
  loadObjectStorageConfig,
} from './storage';
export {
  type UrlReputation,
  type UrlReputationResult,
  type UrlVerdict,
  URL_REPUTATION_LIMITS,
  createWebRiskReputation,
  loadUrlReputation,
} from './url-reputation';
