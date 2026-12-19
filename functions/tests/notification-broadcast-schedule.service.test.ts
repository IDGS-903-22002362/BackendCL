import { Timestamp } from "firebase-admin/firestore";

const createBroadcast = jest.fn();
const docs = new Map<string, Record<string, any>>();

const docRef = (id: string) => ({
  id,
  update: jest.fn(async (patch: Record<string, any>) => {
    docs.set(id, { ...docs.get(id), ...patch });
  }),
  create: jest.fn(async (data: Record<string, any>) => {
    if (docs.has(id)) {
      throw Object.assign(new Error("exists"), { code: 6 });
    }
    docs.set(id, data);
  }),
});

jest.mock("../src/config/firebase", () => ({
  firestoreTienda: {
    collection: jest.fn(() => ({
      doc: jest.fn((id?: string) => docRef(id || "auto")),
      where: jest.fn((_field: string, _op: string, value: string) => ({
        get: jest.fn(async () => ({
          docs: [...docs.entries()]
            .filter(([, data]) => data.status === value)
            .map(([id, data]) => ({ id, data: () => data })),
        })),
      })),
    })),
    runTransaction: jest.fn(async (fn: any) =>
      fn({
        get: async (ref: { id: string }) => ({
          id: ref.id,
          exists: docs.has(ref.id),
          data: () => docs.get(ref.id),
        }),
        update: (ref: { id: string }, patch: Record<string, any>) => {
          docs.set(ref.id, { ...docs.get(ref.id), ...patch });
        },
      }),
    ),
  },
}));

jest.mock("../src/services/notifications/notification-broadcast.service", () => ({
  __esModule: true,
  default: { createBroadcast },
}));

import scheduleService from "../src/services/notifications/notification-broadcast-schedule.service";

const at = (iso: string) => Timestamp.fromDate(new Date(iso));
const seed = (id: string, scheduledAt: string, status = "scheduled") =>
  docs.set(id, { status, scheduledAt: at(scheduledAt), title: "T", body: "B" });

describe("notificationBroadcastScheduleService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    docs.clear();
    createBroadcast.mockResolvedValue({
      broadcastId: "b1",
      targetedUsers: 10,
      totalTokens: 12,
      totalChunks: 1,
      status: "queued",
    });
  });

  it("sends only the broadcasts whose time has come", async () => {
    seed("due", "2026-12-19T06:01:00Z");
    seed("later", "2026-12-19T18:01:00Z");

    const results = await scheduleService.dispatchDue(
      new Date("2026-12-19T06:01:20Z"),
    );

    expect(results).toEqual([
      { id: "due", status: "dispatched", broadcastId: "b1" },
    ]);
    expect(createBroadcast).toHaveBeenCalledTimes(1);
    expect(createBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "T", body: "B" }),
    );
    expect(docs.get("due")).toMatchObject({
      status: "dispatched",
      broadcastId: "b1",
      totalTokens: 12,
    });
    expect(docs.get("later")?.status).toBe("scheduled");
  });

  it("does not send the same broadcast on the next run", async () => {
    seed("due", "2026-12-19T06:01:00Z");

    await scheduleService.dispatchDue(new Date("2026-12-19T06:01:20Z"));
    await scheduleService.dispatchDue(new Date("2026-12-19T06:02:20Z"));

    expect(createBroadcast).toHaveBeenCalledTimes(1);
  });

  it("expires a broadcast that is more than two hours late", async () => {
    seed("stale", "2026-12-19T06:01:00Z");

    const results = await scheduleService.dispatchDue(
      new Date("2026-12-19T09:00:00Z"),
    );

    expect(results[0]).toMatchObject({ id: "stale", status: "expired" });
    expect(createBroadcast).not.toHaveBeenCalled();
    expect(docs.get("stale")?.status).toBe("expired");
  });

  it("marks the broadcast failed and does not retry it", async () => {
    seed("due", "2026-12-19T06:01:00Z");
    createBroadcast.mockRejectedValueOnce(new Error("boom"));

    await scheduleService.dispatchDue(new Date("2026-12-19T06:01:20Z"));
    await scheduleService.dispatchDue(new Date("2026-12-19T06:02:20Z"));

    expect(createBroadcast).toHaveBeenCalledTimes(1);
    expect(docs.get("due")).toMatchObject({ status: "failed", lastError: "boom" });
  });

  it("does not overwrite an already scheduled id", async () => {
    const input = {
      id: "fixed",
      scheduledAt: new Date("2026-12-19T06:01:00Z"),
      title: "T",
      body: "B",
    };

    expect((await scheduleService.schedule(input)).created).toBe(true);
    expect((await scheduleService.schedule(input)).created).toBe(false);
  });
});
