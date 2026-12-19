import { Timestamp } from "firebase-admin/firestore";

export type NotificationEventType =
  | "order_created"
  | "order_confirmed"
  | "order_shipped"
  | "order_delivered"
  | "pickup_paid_pending_preparation"
  | "pickup_ready_for_pickup"
  | "pickup_picked_up"
  | "pickup_expired"
  | "pickup_reminder"
  | "cart_abandoned"
  | "product_restocked"
  | "price_drop"
  | "product_rating_reminder"
  | "inactive_user"
  | "promo_campaign"
  | "matchday_campaign"
  | "probable_repurchase"
  | "streak_reminder"
  | "birthday"
  | "manual_test"
  | "manual_broadcast";

export type NotificationCategory =
  | "order"
  | "cart"
  | "restock"
  | "price_drop"
  | "promo"
  | "matchday"
  | "reactivation"
  | "recommendation"
  | "streak"
  | "birthday"
  | "test";

export type NotificationPriority = "normal" | "high";

export type NotificationEventStatus =
  | "queued"
  | "processing"
  | "processed"
  | "skipped"
  | "failed";

export type NotificationDeliveryStatus =
  | "queued"
  | "sent"
  | "skipped"
  | "failed"
  | "invalid_token";

export type NotificationDeliveryMode = "token" | "topic";

export type NotificationEntityType =
  | "order"
  | "product"
  | "cart"
  | "campaign"
  | "promo"
  | "user"
  | "streak"
  | "notification";

export interface NotificationQuietHours {
  enabled: boolean;
  startHour: number;
  endHour: number;
}

export interface NotificationPreferenceDocument {
  id?: string;
  userId: string;
  pushEnabled: boolean;
  transactionalEnabled: boolean;
  orderUpdatesEnabled: boolean;
  cartRemindersEnabled: boolean;
  restockEnabled: boolean;
  priceDropEnabled: boolean;
  ratingRemindersEnabled: boolean;
  marketingEnabled: boolean;
  matchdayEnabled: boolean;
  reactivationEnabled: boolean;
  recommendationsEnabled: boolean;
  streakRemindersEnabled: boolean;
  birthdayNotificationsEnabled: boolean;
  quietHours: NotificationQuietHours;
  timezone: string;
  locale: string;
  maxMarketingPerDay: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface DevicePushToken {
  id?: string;
  userId: string;
  deviceId: string;
  token: string;
  platform: "ios" | "android" | "web";
  enabled: boolean;
  locale?: string;
  timezone?: string;
  appVersion?: string;
  buildNumber?: string;
  lastSeenAt: Timestamp;
  lastSentAt?: Timestamp;
  lastFailureAt?: Timestamp;
  invalidReason?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface NotificationEvent {
  id?: string;
  eventType: NotificationEventType;
  category: NotificationCategory;
  userId: string;
  productId?: string;
  orderId?: string;
  cartId?: string;
  campaignId?: string;
  promoId?: string;
  entityType: NotificationEntityType;
  entityId: string;
  fingerprint: string;
  deliveryMode: NotificationDeliveryMode;
  topic?: string;
  priority: NotificationPriority;
  status: NotificationEventStatus;
  sourceData: Record<string, unknown>;
  triggerSource?: string;
  skipReason?: string;
  lastError?: string;
  processedAt?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface GeneratedPushCopy {
  send: boolean;
  title: string;
  body: string;
  deeplink: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  reasoningTag: string;
  screen: string;
  promptVersion?: string;
  modelVersion?: string;
  source: "ai" | "fallback";
}

export interface NotificationDeliveryRecord {
  id?: string;
  eventId: string;
  fingerprint: string;
  userId: string;
  eventType: NotificationEventType;
  category: NotificationCategory;
  status: NotificationDeliveryStatus;
  channel: "push" | "in_app";
  deliveryMode: NotificationDeliveryMode;
  deviceId?: string;
  token?: string;
  topic?: string;
  entityType: NotificationEntityType;
  entityId: string;
  title?: string;
  body?: string;
  deeplink?: string;
  screen?: string;
  priority?: NotificationPriority;
  skipReason?: string;
  providerMessageId?: string;
  providerErrorCode?: string;
  providerErrorMessage?: string;
  localDayKey?: string;
  createdAt: Timestamp;
  sentAt?: Timestamp;
}

export interface NotificationCampaignDocument {
  id?: string;
  active: boolean;
  type: "promo_campaign" | "matchday_campaign";
  title?: string;
  description?: string;
  startsAt?: Timestamp;
  endsAt?: Timestamp;
  deliveryMode?: NotificationDeliveryMode;
  topic?: string;
  lineIds?: string[];
  categoryIds?: string[];
  productIds?: string[];
  sourceData?: Record<string, unknown>;
  lastEnqueuedAt?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface NotificationEligibilityResult {
  allowed: boolean;
  reason?: string;
  devices: DevicePushToken[];
  preference: NotificationPreferenceDocument;
  localDayKey: string;
  timezone: string;
}

export type NotificationBroadcastStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed";

export type NotificationBroadcastChunkStatus =
  | "queued"
  | "processing"
  | "done"
  | "failed";

/** Texto ya resuelto de un broadcast. Se congela al crear el job. */
export interface NotificationBroadcastCopy {
  title: string;
  body: string;
  deeplink: string;
  screen: string;
  category: NotificationCategory;
  priority: NotificationPriority;
}

export interface NotificationBroadcastTarget {
  userId: string;
  deviceId: string;
  token: string;
}

/** Filtros opcionales de audiencia de un broadcast. */
export interface NotificationBroadcastAudienceFilter {
  /** Solo dispositivos de estas plataformas. */
  platforms?: Array<DevicePushToken["platform"]>;
  /**
   * Solo dispositivos de la app (iOS/Android) con build menor o igual a esta,
   * p. ej. para pedir que actualicen quienes siguen en una versión vieja.
   * Una build ausente o no numérica cuenta como vieja.
   */
  maxBuildNumber?: number;
}

export interface NotificationBroadcastJob {
  id?: string;
  status: NotificationBroadcastStatus;
  copy: NotificationBroadcastCopy;
  requestedUserIds: string[];
  audienceFilter?: NotificationBroadcastAudienceFilter;
  targetedUsers: number;
  totalTokens: number;
  totalChunks: number;
  chunksCompleted: number;
  sent: number;
  failed: number;
  invalidTokens: number;
  createdBy?: string;
  lastError?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  completedAt?: Timestamp;
}

export interface NotificationBroadcastChunk {
  id?: string;
  broadcastId: string;
  chunkIndex: number;
  status: NotificationBroadcastChunkStatus;
  copy: NotificationBroadcastCopy;
  targets: NotificationBroadcastTarget[];
  attempt: number;
  sent: number;
  failed: number;
  invalidTokens: number;
  lastError?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  processedAt?: Timestamp;
}

export interface NotificationBroadcastCreationResult {
  broadcastId: string;
  status: NotificationBroadcastStatus;
  targetedUsers: number;
  totalTokens: number;
  totalChunks: number;
}

export type NotificationScheduledBroadcastStatus =
  | "scheduled"
  | "dispatching"
  | "dispatched"
  | "expired"
  | "failed"
  | "cancelled";

/**
 * Broadcast que se dispara solo a una hora fija. El cron lo convierte en un
 * `NotificationBroadcastJob` normal cuando llega `scheduledAt`.
 */
export interface NotificationScheduledBroadcast {
  id?: string;
  status: NotificationScheduledBroadcastStatus;
  scheduledAt: Timestamp;
  title: string;
  body: string;
  deeplink?: string;
  screen?: string;
  priority?: NotificationPriority;
  userIds?: string[];
  createdBy?: string;
  broadcastId?: string;
  targetedUsers?: number;
  totalTokens?: number;
  lastError?: string;
  dispatchedAt?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface NotificationProcessingResult {
  eventId: string;
  status: NotificationEventStatus;
  skipReason?: string;
  deliveries: NotificationDeliveryRecord[];
  copy?: GeneratedPushCopy;
}

/**
 * Payload de navegación del espejo in-app. Mismos campos que viajan en `data`
 * del push, para que el cliente resuelva el destino con la misma lógica.
 */
export interface NotificationInboxPayload {
  notificationId: string;
  eventId: string;
  type: string;
  category: string;
  entityType: string;
  entityId: string;
  deeplink: string;
  screen: string;
  priority: string;
}

/** Notificación de la bandeja del usuario, ya normalizada para el cliente. */
export interface NotificationInboxItem {
  id: string;
  type: string;
  category: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
  readAt?: string;
  payload: NotificationInboxPayload;
}

export interface NotificationInboxPage {
  items: NotificationInboxItem[];
  unreadCount: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface NotificationInboxReadResult {
  updated: number;
  unreadCount: number;
}

export interface NotificationInboxDeleteResult {
  deleted: boolean;
  unreadCount: number;
}
