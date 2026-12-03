import {
  broadcastNotificationSchema,
  manualNotificationTestSchema,
} from "../src/middleware/validators/notification.validator";
import { resolveNotificationCategory } from "../src/services/notifications/notification.utils";

describe("manual notification validators", () => {
  it("accepts a valid /prueba payload", () => {
    const parsed = manualNotificationTestSchema.parse({
      userId: "uid_123",
      title: "Hola",
      body: "Entra para ver novedades",
      deeplink: "clubleon://shop/home",
      screen: "home",
      priority: "high",
    });

    expect(parsed.userId).toBe("uid_123");
    expect(parsed.title).toBe("Hola");
  });

  it("accepts a broadcast to all users when userIds is omitted", () => {
    const parsed = broadcastNotificationSchema.parse({
      title: "Hola",
      body: "Entra para ver novedades",
    });

    expect(parsed.userIds).toBeUndefined();
    expect(parsed.body).toContain("novedades");
  });

  it("accepts a targeted broadcast list", () => {
    const parsed = broadcastNotificationSchema.parse({
      title: "Hola",
      body: "Entra para ver novedades",
      userIds: ["uid_a", "uid_b"],
      deeplink: "clubleon://shop/home",
      screen: "home",
    });

    expect(parsed.userIds).toEqual(["uid_a", "uid_b"]);
  });

  it("maps manual_broadcast to test category", () => {
    expect(resolveNotificationCategory("manual_broadcast")).toBe("test");
    expect(resolveNotificationCategory("manual_test")).toBe("test");
  });
});

describe("broadcast audience filter validator", () => {
  const base = {
    title: "Actualiza la app",
    body: "Hay una nueva version con mejoras",
  };

  it("accepts platforms and maxBuildNumber", () => {
    const parsed = broadcastNotificationSchema.parse({
      ...base,
      platforms: ["android", "ios"],
      maxBuildNumber: 11,
    });

    expect(parsed.platforms).toEqual(["android", "ios"]);
    expect(parsed.maxBuildNumber).toBe(11);
  });

  it("leaves both filters undefined when omitted", () => {
    const parsed = broadcastNotificationSchema.parse(base);

    expect(parsed.platforms).toBeUndefined();
    expect(parsed.maxBuildNumber).toBeUndefined();
  });

  const invalidFilters: Array<[string, Record<string, unknown>]> = [
    ["a negative build", { maxBuildNumber: -1 }],
    ["a decimal build", { maxBuildNumber: 11.5 }],
    ["a build sent as text", { maxBuildNumber: "11" }],
    ["an empty platforms list", { platforms: [] }],
    ["an unknown platform", { platforms: ["windows"] }],
  ];

  it.each(invalidFilters)("rejects %s", (_label, filter) => {
    expect(
      broadcastNotificationSchema.safeParse({ ...base, ...filter }).success,
    ).toBe(false);
  });

  it("rejects maxBuildNumber when platforms only has web", () => {
    const result = broadcastNotificationSchema.safeParse({
      ...base,
      platforms: ["web"],
      maxBuildNumber: 11,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path)).toEqual([
        ["platforms"],
      ]);
    }
  });
});
