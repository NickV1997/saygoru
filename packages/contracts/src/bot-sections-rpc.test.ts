import { describe, expect, it } from "vitest";
import { appContract } from "./rpc.js";

describe("botSections.create input", () => {
  const schema = appContract.botSections.create["~orpc"].inputSchema!;
  const parse = (input: unknown) => schema["~standard"].validate(input);

  it("makes an empty section from a name alone", async () => {
    expect(await parse({ name: "Turf business" })).toEqual({ value: { name: "Turf business" } });
  });

  it("moves one bot or group chat into the new section", async () => {
    expect(await parse({ botId: "bot-1", name: "Work" })).toHaveProperty("value");
    expect(await parse({ groupId: "group-1", name: "Work" })).toHaveProperty("value");
  });

  it("refuses a bot and a group chat together", async () => {
    expect(await parse({ botId: "bot-1", groupId: "group-1", name: "Work" })).toHaveProperty(
      "issues",
    );
  });
});
