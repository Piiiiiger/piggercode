import { describe, expect, it } from "vitest";

import { ConnectedServiceIdSchema, RELEASED_CONNECTED_SERVICE_IDS } from "@piggercode/protocol";

import { CURRENT_CONNECTED_SERVICE_READER_ROOM, RELEASED_CONNECTED_SERVICE_READER_ROOM, getSocketRooms } from "./socketRooms";

const connectedServiceIds = ConnectedServiceIdSchema.options;

describe("getSocketRooms", () => {
    it("includes the shared user room for user-scoped clients", () => {
        expect(getSocketRooms({ userId: "u1", clientType: "user-scoped", connectedServiceIds })).toEqual([
            "user:u1",
            "user-scoped:u1",
            CURRENT_CONNECTED_SERVICE_READER_ROOM,
        ]);
    });

    it("counts a client that does not name every kind of account among the released readers", () => {
        for (const named of [undefined, RELEASED_CONNECTED_SERVICE_IDS]) {
            expect(getSocketRooms({ userId: "u1", clientType: "user-scoped", connectedServiceIds: named })).toEqual([
                "user:u1",
                "user-scoped:u1",
                RELEASED_CONNECTED_SERVICE_READER_ROOM,
            ]);
        }
    });

    it("includes session room for session-scoped clients", () => {
        expect(getSocketRooms({ userId: "u1", clientType: "session-scoped", sessionId: "s1", connectedServiceIds })).toEqual([
            "user:u1",
            "session:s1",
            "session:s1:u1",
            CURRENT_CONNECTED_SERVICE_READER_ROOM,
        ]);
    });

    it("includes machine room for machine-scoped clients", () => {
        expect(getSocketRooms({ userId: "u1", clientType: "machine-scoped", machineId: "m1", connectedServiceIds })).toEqual([
            "user-machines:u1",
            "machine:m1:u1",
            CURRENT_CONNECTED_SERVICE_READER_ROOM,
        ]);
    });

    it("throws on missing required IDs", () => {
        expect(() => getSocketRooms({ userId: "u1", clientType: "session-scoped" })).toThrow(/sessionId/i);
        expect(() => getSocketRooms({ userId: "u1", clientType: "machine-scoped" })).toThrow(/machineId/i);
    });
});
