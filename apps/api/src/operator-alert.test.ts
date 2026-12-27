import { describe, expect, it } from "vitest";
import { operatorAlertRoutes, operatorAlertToken } from "./operator-alert.js";
import type { PushMessage } from "./push/messages.js";

function setup() {
  const sent: Array<{ userId: string; message: PushMessage }> = [];
  const token = operatorAlertToken("test-secret");
  const app = operatorAlertRoutes({
    token,
    owners: async () => ["owner-1", "owner-2"],
    send: async (userId, message) => {
      sent.push({ userId, message });
      return 1;
    },
  });
  const post = (body: unknown, auth = `Bearer ${token}`) =>
    app.request("/internal/alert", {
      method: "POST",
      headers: { authorization: auth, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { sent, post };
}

describe("operator alerts", () => {
  it("derives a stable key from the auth secret", () => {
    expect(operatorAlertToken("a")).toBe(operatorAlertToken("a"));
    expect(operatorAlertToken("a")).not.toBe(operatorAlertToken("b"));
  });

  it("notifies every owner", async () => {
    const { sent, post } = setup();
    const response = await post({ title: "Saygoru is down", body: "The API stopped answering." });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sent: 2 });
    expect(sent.map((item) => item.userId)).toEqual(["owner-1", "owner-2"]);
    expect(sent[0]?.message).toMatchObject({
      kind: "problem",
      tag: "saygoru-health",
      title: "Saygoru is down",
    });
  });

  it("rejects a missing or wrong key", async () => {
    const { sent, post } = setup();
    expect((await post({ title: "x" }, "")).status).toBe(401);
    expect((await post({ title: "x" }, `Bearer ${operatorAlertToken("other")}`)).status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it("requires a title and clips long text", async () => {
    const { sent, post } = setup();
    expect((await post({ body: "no title" })).status).toBe(400);
    await post({ title: "t".repeat(500), body: "b".repeat(5000) });
    expect(sent[0]?.message.title).toHaveLength(80);
    expect(sent[0]?.message.body).toHaveLength(300);
  });
});
