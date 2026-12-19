import { Timestamp } from "firebase-admin/firestore";
import { firestoreTienda } from "../../config/firebase";
import {
  NotificationPriority,
  NotificationScheduledBroadcast,
} from "../../models/notificacion.model";
import logger from "../../utils/logger";
import { notificationCollections } from "./collections";
import notificationBroadcastService from "./notification-broadcast.service";

/**
 * Si el cron encuentra un envio con mas de este retraso ya no lo manda: un
 * "tienes 48 horas" que sale horas tarde dice algo falso.
 */
export const SCHEDULED_BROADCAST_MAX_DELAY_MS = 2 * 60 * 60 * 1000;

export type ScheduleBroadcastInput = {
  /** Id fijo para que volver a programar lo mismo no duplique el envio. */
  id?: string;
  scheduledAt: Date;
  title: string;
  body: string;
  deeplink?: string;
  screen?: string;
  priority?: NotificationPriority;
  userIds?: string[];
  createdBy?: string;
};

export type ScheduledBroadcastDispatchResult = {
  id: string;
  status: "dispatched" | "expired" | "failed" | "skipped";
  broadcastId?: string;
  reason?: string;
};

class NotificationBroadcastScheduleService {
  private readonly baseLogger = logger.child({
    component: "notification-broadcast-schedule-service",
  });

  private collection() {
    return firestoreTienda.collection(
      notificationCollections.scheduledBroadcasts,
    );
  }

  /**
   * Registra un broadcast para una hora futura. Con `id` es idempotente: si ya
   * existe no lo toca y devuelve `created: false`.
   */
  async schedule(
    input: ScheduleBroadcastInput,
  ): Promise<{ id: string; created: boolean }> {
    const ref = input.id ? this.collection().doc(input.id) : this.collection().doc();
    const now = Timestamp.now();

    const document: Omit<NotificationScheduledBroadcast, "id"> = {
      status: "scheduled",
      scheduledAt: Timestamp.fromDate(input.scheduledAt),
      title: input.title,
      body: input.body,
      deeplink: input.deeplink,
      screen: input.screen,
      priority: input.priority,
      userIds: input.userIds,
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await ref.create(document);
    } catch (error) {
      const code = (error as { code?: number | string }).code;
      if (code === 6 || code === "already-exists") {
        return { id: ref.id, created: false };
      }
      throw error;
    }

    this.baseLogger.info("notification_scheduled_broadcast_created", {
      id: ref.id,
      scheduledAt: input.scheduledAt.toISOString(),
    });

    return { id: ref.id, created: true };
  }

  /**
   * Toma el envio solo si sigue en `scheduled`, para que dos corridas del cron
   * que se encimen no lo manden dos veces.
   */
  private async claim(
    id: string,
    now: Date,
  ): Promise<
    | { outcome: "claimed"; scheduled: NotificationScheduledBroadcast }
    | { outcome: "expired" | "skipped"; reason: string }
  > {
    const ref = this.collection().doc(id);

    return firestoreTienda.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        return { outcome: "skipped" as const, reason: "not_found" };
      }

      const scheduled = snapshot.data() as NotificationScheduledBroadcast;

      if (scheduled.status !== "scheduled") {
        return {
          outcome: "skipped" as const,
          reason: `already_${scheduled.status}`,
        };
      }

      const dueAt = scheduled.scheduledAt.toMillis();

      if (dueAt > now.getTime()) {
        return { outcome: "skipped" as const, reason: "not_due" };
      }

      const updatedAt = Timestamp.now();

      if (now.getTime() - dueAt > SCHEDULED_BROADCAST_MAX_DELAY_MS) {
        transaction.update(ref, {
          status: "expired",
          lastError: "Se paso la ventana de envio",
          updatedAt,
        });
        return { outcome: "expired" as const, reason: "too_late" };
      }

      transaction.update(ref, { status: "dispatching", updatedAt });
      return {
        outcome: "claimed" as const,
        scheduled: { ...scheduled, id: snapshot.id },
      };
    });
  }

  async dispatchDue(
    now: Date = new Date(),
  ): Promise<ScheduledBroadcastDispatchResult[]> {
    // Son pocos documentos: filtrar la hora en memoria evita un indice compuesto.
    const snapshot = await this.collection()
      .where("status", "==", "scheduled")
      .get();

    const dueIds = snapshot.docs
      .filter((doc) => {
        const scheduledAt = (doc.data() as NotificationScheduledBroadcast)
          .scheduledAt;
        return scheduledAt?.toMillis() <= now.getTime();
      })
      .map((doc) => doc.id);

    const results: ScheduledBroadcastDispatchResult[] = [];

    for (const id of dueIds) {
      const claim = await this.claim(id, now);

      if (claim.outcome !== "claimed") {
        this.baseLogger.warn("notification_scheduled_broadcast_not_sent", {
          id,
          outcome: claim.outcome,
          reason: claim.reason,
        });
        results.push({ id, status: claim.outcome, reason: claim.reason });
        continue;
      }

      const { scheduled } = claim;
      const ref = this.collection().doc(id);

      try {
        const broadcast = await notificationBroadcastService.createBroadcast({
          title: scheduled.title,
          body: scheduled.body,
          deeplink: scheduled.deeplink,
          screen: scheduled.screen,
          priority: scheduled.priority,
          userIds: scheduled.userIds,
          createdBy: scheduled.createdBy || `scheduled:${id}`,
        });

        const dispatchedAt = Timestamp.now();
        await ref.update({
          status: "dispatched",
          broadcastId: broadcast.broadcastId,
          targetedUsers: broadcast.targetedUsers,
          totalTokens: broadcast.totalTokens,
          dispatchedAt,
          updatedAt: dispatchedAt,
        });

        this.baseLogger.info("notification_scheduled_broadcast_dispatched", {
          id,
          broadcastId: broadcast.broadcastId,
          targetedUsers: broadcast.targetedUsers,
          totalTokens: broadcast.totalTokens,
        });

        results.push({
          id,
          status: "dispatched",
          broadcastId: broadcast.broadcastId,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Error desconocido";

        // No se reintenta solo: el broadcast pudo haber escrito lotes antes de
        // fallar y un reintento mandaria la notificacion dos veces.
        this.baseLogger.error("notification_scheduled_broadcast_failed", {
          id,
          message,
        });

        await ref.update({
          status: "failed",
          lastError: message,
          updatedAt: Timestamp.now(),
        });

        results.push({ id, status: "failed", reason: message });
      }
    }

    return results;
  }
}

export const notificationBroadcastScheduleService =
  new NotificationBroadcastScheduleService();
export default notificationBroadcastScheduleService;
