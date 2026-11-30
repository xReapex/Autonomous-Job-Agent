import { describe, expect, test } from "bun:test";
import { applySelection, isAuthorizedPrincipal } from "./discord_action.ts";

function deps(events: string[], picked = true) {
  return {
    markApplied: async (_n: number) => { events.push("mark"); return picked; },
    acknowledge: async () => { events.push("ack"); },
    triggerAgent: async () => { events.push("trigger"); },
    confirm: async (_message: string) => { events.push("confirm"); },
    deny: async () => { events.push("deny"); },
  };
}

describe("Discord apply button", () => {
  test("authorization is fail-closed and exact", () => {
    expect(isAuthorizedPrincipal("100000000000001", "")).toBe(false);
    expect(isAuthorizedPrincipal("intruder", "100000000000001")).toBe(false);
    expect(isAuthorizedPrincipal("100000000000001", "100000000000001")).toBe(true);
  });

  test("fails closed for a user other than the configured principal", async () => {
    const events: string[] = [];
    const result = await applySelection({
      actorUserId: "intruder", authorizedUserId: "100000000000001", number: 3,
    }, deps(events));
    expect(result).toBe("unauthorized");
    expect(events).toEqual(["deny"]);
  });

  test("records a manual application without starting Hermes", async () => {
    const events: string[] = [];
    const result = await applySelection({
      actorUserId: "100000000000001", authorizedUserId: "100000000000001", number: 3,
    }, deps(events));
    expect(result).toBe("recorded");
    expect(events).toEqual(["mark", "ack"]);
  });

  test("does not start Hermes when no offer matches the button", async () => {
    const events: string[] = [];
    const result = await applySelection({
      actorUserId: "100000000000001", authorizedUserId: "100000000000001", number: 99,
    }, deps(events, false));
    expect(result).toBe("missing");
    expect(events).toEqual(["mark", "ack", "confirm"]);
  });
});
