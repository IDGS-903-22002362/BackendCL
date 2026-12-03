import { firestoreApp } from "../../config/app.firebase";
import {
  DevicePushToken,
  NotificationBroadcastAudienceFilter,
  NotificationBroadcastTarget,
  NotificationPreferenceDocument,
} from "../../models/notificacion.model";
import logger from "../../utils/logger";
import { notificationCollections } from "./collections";
import deviceTokenService from "./device-token.service";
import { isAppBuildAtMost, reportsBuildNewerThan } from "./notification.utils";

export interface BroadcastAudience {
  targets: NotificationBroadcastTarget[];
  targetedUsers: number;
  optedOutUsers: number;
  duplicateTokens: number;
}

class NotificationBroadcastAudienceService {
  private readonly baseLogger = logger.child({
    component: "notification-broadcast-audience-service",
  });

  /**
   * Usuarios que apagaron el push por completo. Se resuelve con una sola
   * consulta collection group en lugar de una lectura de preferencias por
   * usuario.
   */
  private async loadOptedOutUserIds(): Promise<Set<string>> {
    const snapshot = await firestoreApp
      .collectionGroup(notificationCollections.userPreferences)
      .where("pushEnabled", "==", false)
      .get();

    const optedOut = new Set<string>();

    for (const doc of snapshot.docs) {
      const preference = doc.data() as Partial<NotificationPreferenceDocument>;
      const userId =
        typeof preference.userId === "string"
          ? preference.userId.trim()
          : doc.ref.parent.parent?.id?.trim();

      if (userId) {
        optedOut.add(userId);
      }
    }

    return optedOut;
  }

  /**
   * Tokens que, segun alguno de sus registros, ya corren una build mas nueva
   * que `maxBuild`. Un mismo token puede seguir registrado bajo otro deviceId
   * con la build vieja; si cualquiera de sus registros dice que ya actualizo,
   * no se le pide actualizar.
   */
  private collectUpdatedTokens(
    devices: DevicePushToken[],
    maxBuild: number,
  ): Set<string> {
    const updated = new Set<string>();

    for (const device of devices) {
      const token = device.token?.trim();

      if (token && reportsBuildNewerThan(device, maxBuild)) {
        updated.add(token);
      }
    }

    return updated;
  }

  async resolve(
    requestedUserIds: string[],
    filter: NotificationBroadcastAudienceFilter = {},
  ): Promise<BroadcastAudience> {
    const [devices, optedOutUserIds] = await Promise.all([
      deviceTokenService.listActiveDevices(
        requestedUserIds.length > 0 ? requestedUserIds : undefined,
      ),
      this.loadOptedOutUserIds(),
    ]);

    const platforms =
      filter.platforms && filter.platforms.length > 0
        ? new Set(filter.platforms)
        : undefined;
    const { maxBuildNumber } = filter;
    const updatedTokens =
      maxBuildNumber === undefined
        ? new Set<string>()
        : this.collectUpdatedTokens(devices, maxBuildNumber);

    const seenTokens = new Set<string>();
    const uniqueUsers = new Set<string>();
    const targets: NotificationBroadcastTarget[] = [];
    let optedOutCount = 0;
    let duplicateTokens = 0;
    let excludedByPlatform = 0;
    let excludedByBuild = 0;

    for (const device of devices) {
      const userId = device.userId?.trim();
      const token = device.token?.trim();

      if (!userId || !token) {
        continue;
      }

      if (platforms && !platforms.has(device.platform)) {
        excludedByPlatform += 1;
        continue;
      }

      if (
        maxBuildNumber !== undefined &&
        (!isAppBuildAtMost(device, maxBuildNumber) || updatedTokens.has(token))
      ) {
        excludedByBuild += 1;
        continue;
      }

      if (optedOutUserIds.has(userId)) {
        optedOutCount += 1;
        continue;
      }

      // El mismo token puede estar registrado bajo varios deviceId; enviarlo
      // dos veces duplica la notificacion en el dispositivo.
      if (seenTokens.has(token)) {
        duplicateTokens += 1;
        continue;
      }

      seenTokens.add(token);
      uniqueUsers.add(userId);
      targets.push({
        userId,
        deviceId: device.deviceId?.trim() || device.id || "unknown",
        token,
      });
    }

    this.baseLogger.info("notification_broadcast_audience_resolved", {
      requestedUsers: requestedUserIds.length,
      activeDevices: devices.length,
      targets: targets.length,
      targetedUsers: uniqueUsers.size,
      optedOutDevices: optedOutCount,
      duplicateTokens,
      ...(platforms ? { platforms: [...platforms], excludedByPlatform } : {}),
      ...(maxBuildNumber !== undefined
        ? { maxBuildNumber, excludedByBuild }
        : {}),
    });

    return {
      targets,
      targetedUsers: uniqueUsers.size,
      optedOutUsers: optedOutCount,
      duplicateTokens,
    };
  }
}

export const notificationBroadcastAudienceService =
  new NotificationBroadcastAudienceService();
export default notificationBroadcastAudienceService;
