import type { Actor } from "@saygoru/contracts";
import { describe, expect, it, vi } from "vitest";
import { sendThreadMessage } from "./thread-target.js";
import { openWizard, wizardInstructions } from "./wizard.js";

vi.mock("./thread-target.js", () => ({
  resolveThreadTarget: vi.fn(async () => ({ kind: "bot", threadId: "thread-wizard" })),
  sendThreadMessage: vi.fn(async () => ({ eventSeq: 1, runIds: ["run-1"] })),
}));

const actor = { userId: "user-1", spaceId: "space-1" } as Actor;

describe("wizardInstructions", () => {
  it("names this deployment's OAuth redirect so the user can register a client", () => {
    expect(wizardInstructions("https://saygoru.example.test")).toContain(
      "https://saygoru.example.test/mcp/oauth/callback",
    );
  });
});

describe("openWizard", () => {
  it("starts the walkthrough for an app the member picked", async () => {
    const instructions = wizardInstructions("https://saygoru.example.test");
    const wizard = {
      id: "wizard-1",
      name: "Wizard",
      color: "#EF4444",
      avatarSet: "saygoru",
      instructions,
      threadId: "thread-wizard",
    };
    const transaction = vi.fn();
    const deps = {
      prisma: { $transaction: transaction },
      events: {},
      jobs: {},
      repos: { listBots: vi.fn(async () => [wizard]) },
      webOrigin: "https://saygoru.example.test",
    } as unknown as Parameters<typeof openWizard>[0];

    await expect(openWizard(deps, actor, "connect", { name: "Gmail" })).resolves.toBe(wizard);

    expect(sendThreadMessage).toHaveBeenCalledWith(
      deps,
      actor,
      { kind: "bot", threadId: "thread-wizard" },
      { text: "Help me connect Gmail." },
    );
    // The member's request replaces the generic opening question.
    expect(transaction).not.toHaveBeenCalled();
  });

  it("continues from a plugin the member just added, saying what was installed", async () => {
    const instructions = wizardInstructions("https://saygoru.example.test");
    const wizard = {
      id: "wizard-1",
      name: "Wizard",
      color: "#EF4444",
      avatarSet: "saygoru",
      instructions,
      threadId: "thread-wizard",
    };
    const findFirst = vi.fn(async () => ({
      mcpServers: [{ endpoint: "https://gmailmcp.example.test/mcp/v1" }],
      _count: { agentSkills: 3 },
    }));
    const needsOAuthClient = vi.fn(async () => true);
    const deps = {
      prisma: { capabilityInstall: { findFirst } },
      events: {},
      jobs: {},
      repos: { listBots: vi.fn(async () => [wizard]) },
      webOrigin: "https://saygoru.example.test",
      needsOAuthClient,
    } as unknown as Parameters<typeof openWizard>[0];

    await openWizard(deps, actor, "connect", { name: "Gmail", pluginInstallId: "install-1" });

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "install-1", userId: "user-1", kind: "plugin" } }),
    );
    expect(needsOAuthClient).toHaveBeenCalledWith("https://gmailmcp.example.test/mcp/v1");
    expect(vi.mocked(sendThreadMessage).mock.calls.at(-1)?.[3]).toEqual({
      text: "Help me connect Gmail. I added its plugin and its 3 skills. It needs its own OAuth client to sign in.",
    });
  });
});
