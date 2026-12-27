import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AdapterContext } from "@saygoru/adapter-kit";
import { describe, expect, it } from "vitest";
import { FakeSandboxProvider } from "./fake-sandbox.js";
import { selectBuiltinToolsForRun } from "./run-tool-selection.js";
import {
  hostCollect,
  hostExisting,
  hostList,
  hostWrite,
  sandboxCollect,
  teamRelativePath,
} from "./team-computer-bridge.js";

const context = {
  spaceId: "s",
  userId: "u",
  requestId: "r",
  signal: new AbortController().signal,
} as unknown as AdapterContext;

async function desktop() {
  const root = await mkdtemp(path.join(tmpdir(), "team-desktop-"));
  await mkdir(path.join(root, "report", "data"), { recursive: true });
  await writeFile(path.join(root, "report", "summary.md"), "# Q4");
  await writeFile(path.join(root, "report", "data", "sales.csv"), "a,b\n1,2\n");
  await mkdir(path.join(root, "report", "node_modules"));
  await writeFile(path.join(root, "report", "node_modules", "skip.js"), "x");
  await writeFile(path.join(root, ".hidden"), "x");
  return root;
}

describe("team computer paths", () => {
  it("reads ~/Desktop/x, Desktop/x, /x and x as the same place on the owner's Desktop", () => {
    for (const raw of ["~/Desktop/report", "Desktop/report", "/report", "report", "~/report"]) {
      expect(teamRelativePath(raw, "host")).toBe("report");
    }
    expect(teamRelativePath("~/shared/x", "sandbox")).toBe("shared/x");
    expect(() => teamRelativePath("../etc/passwd", "host")).toThrow();
  });
});

describe("the owner's Desktop as the Team Computer", () => {
  it("lists without hidden files", async () => {
    const root = await desktop();
    const top = await hostList(root, "");
    expect(top.map((entry) => entry.path)).toEqual(["report"]);
    expect(
      (await hostList(root, "report")).find((entry) => entry.path === "report/summary.md"),
    ).toMatchObject({
      kind: "file",
      size: 4,
    });
  });

  it("collects a folder keeping its name and shape, skipping node_modules", async () => {
    const root = await desktop();
    const files = await hostCollect(root, "report");
    expect(files.map((file) => file.relative).sort()).toEqual([
      "report/data/sales.csv",
      "report/summary.md",
    ]);
    expect((await hostCollect(root, "report/summary.md")).map((file) => file.relative)).toEqual([
      "summary.md",
    ]);
  });

  it("refuses links that point off the Desktop", async () => {
    const root = await desktop();
    const outside = await mkdtemp(path.join(tmpdir(), "outside-"));
    await writeFile(path.join(outside, "secret.txt"), "nope");
    await symlink(outside, path.join(root, "escape"));
    await expect(hostCollect(root, "escape")).rejects.toThrow(/leaves/);
    await symlink(path.join(outside, "secret.txt"), path.join(root, "report", "sneaky.txt"));
    const files = await hostCollect(root, "report");
    expect(files.map((file) => file.relative)).not.toContain("report/sneaky.txt");
  });

  it("writes new files, never over existing ones unless asked, and never through a link", async () => {
    const root = await desktop();
    await hostWrite(root, "results/out.txt", new TextEncoder().encode("v1"), false);
    expect(await readFile(path.join(root, "results", "out.txt"), "utf8")).toBe("v1");
    await expect(
      hostWrite(root, "results/out.txt", new TextEncoder().encode("v2"), false),
    ).rejects.toThrow(/already exists/);
    await hostWrite(root, "results/out.txt", new TextEncoder().encode("v2"), true);
    expect(await readFile(path.join(root, "results", "out.txt"), "utf8")).toBe("v2");
    expect(await hostExisting(root, ["results/out.txt", "results/new.txt"])).toEqual([
      "results/out.txt",
    ]);

    const outside = await mkdtemp(path.join(tmpdir(), "outside-"));
    await symlink(path.join(outside, "target.txt"), path.join(root, "link.txt"));
    await expect(hostWrite(root, "link.txt", new Uint8Array([1]), true)).rejects.toThrow(/link/);
    await symlink(outside, path.join(root, "away"));
    await expect(hostWrite(root, "away/x.txt", new Uint8Array([1]), false)).rejects.toThrow(
      /leaves/,
    );
  });
});

describe("a sandbox computer", () => {
  it("collects a folder or a single file", async () => {
    const sandbox = new FakeSandboxProvider();
    const ref = await sandbox.provision({ botId: "b1", homePath: "/tmp" }, context);
    await sandbox.writeFile(
      ref,
      { path: "work/app/index.html", content: new TextEncoder().encode("<h1>") },
      context,
    );
    await sandbox.writeFile(
      ref,
      { path: "work/app/css/site.css", content: new TextEncoder().encode("body{}") },
      context,
    );
    const folder = await sandboxCollect(sandbox, ref, "work/app", context);
    expect(folder.map((file) => file.relative).sort()).toEqual([
      "app/css/site.css",
      "app/index.html",
    ]);
    const single = await sandboxCollect(sandbox, ref, "work/app/index.html", context);
    expect(single.map((file) => file.relative)).toEqual(["index.html"]);
  });
});

describe("who gets the bridge", () => {
  const names = (teamComputerBridge: boolean) =>
    selectBuiltinToolsForRun({
      graphicalToolsAllowed: false,
      groupId: null,
      trigger: "user",
      semanticMemoryEnabled: false,
      messagingChannelRun: false,
      teamComputerBridge,
    }).map((tool) => tool.name);

  it("offers it only to agents on their own computer", () => {
    expect(names(true)).toEqual(
      expect.arrayContaining([
        "team_computer_list",
        "copy_from_team_computer",
        "copy_to_team_computer",
      ]),
    );
    expect(names(false)).not.toContain("copy_from_team_computer");
  });
});
