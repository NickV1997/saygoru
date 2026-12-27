import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  displayBotWorkspacePath,
  resolveBotUploadPath,
  resolveBotWorkspaceCwd,
  resolveBotWorkspacePath,
  teamBotWorkspaceDirectory,
} from "./computer-support.js";

describe("Team Computer bot folders", () => {
  it("starts native Team agents on the Desktop and enters a repository only when requested", () => {
    const desktop = `${homedir()}/Desktop`;
    for (const bot of ["developer", "reviewer"]) {
      expect(resolveBotWorkspaceCwd("team", bot, undefined, desktop)).toBe(desktop);
      expect(resolveBotWorkspacePath("team", bot, "notes.txt", desktop)).toBe(
        `${desktop}/notes.txt`,
      );
      expect(resolveBotWorkspaceCwd("team", bot, "./saygoru", desktop)).toBe(`${desktop}/saygoru`);
      expect(resolveBotWorkspacePath("team", bot, "~/Desktop/saygoru", desktop)).toBe(
        `${desktop}/saygoru`,
      );
    }
  });

  it("uses the selected host project as cwd and keeps explicit Desktop paths on the Desktop", () => {
    const root = "/mnt/work/App";
    expect(resolveBotWorkspaceCwd("team", "developer", undefined, root)).toBe(root);
    expect(resolveBotWorkspacePath("team", "reviewer", "src/app.ts", root)).toBe(
      `${root}/src/app.ts`,
    );
    expect(resolveBotWorkspacePath("team", "reviewer", "~/Desktop/notes", root)).toBe(
      `${homedir()}/Desktop/notes`,
    );
  });
  it("starts project members in the same folder for shell and relative file operations", () => {
    const root = "shared/projects/Web client";
    for (const member of ["writer", "reviewer"]) {
      expect(resolveBotWorkspaceCwd("team", member, undefined, root)).toBe(root);
      expect(resolveBotWorkspaceCwd("team", member, "./src", root)).toBe(`${root}/src`);
      expect(resolveBotWorkspacePath("team", member, "src/index.ts", root)).toBe(
        `${root}/src/index.ts`,
      );
      expect(displayBotWorkspacePath("team", member, "src", `${root}/src/index.ts`, root)).toBe(
        "src/index.ts",
      );
      expect(() => resolveBotWorkspacePath("team", member, "../other", root)).toThrow();
    }
  });
  it("uses the bot folder for relative paths and cwd", () => {
    expect(teamBotWorkspaceDirectory("bot-1")).toBe("bots/bot-1");
    expect(resolveBotWorkspacePath("team", "bot-1", "notes/result.txt")).toBe(
      "bots/bot-1/notes/result.txt",
    );
    expect(resolveBotWorkspacePath("team", "bot-1", "")).toBe("bots/bot-1");
    expect(resolveBotWorkspaceCwd("team", "bot-1", undefined)).toBe("bots/bot-1");
    expect(resolveBotWorkspaceCwd("team", "bot-1", "projects/site")).toBe(
      "bots/bot-1/projects/site",
    );
    expect(resolveBotWorkspaceCwd("team", "bot-1", "/Users/me/project")).toBe("/Users/me/project");
  });

  it("preserves Windows absolute working directories even when the backend runs on Linux", () => {
    const drive = String.raw`C:\Users\example\project`;
    const share = String.raw`\\server\share\project`;
    expect(resolveBotWorkspaceCwd("team", "bot-1", drive)).toBe(drive);
    expect(resolveBotWorkspaceCwd("team", "bot-1", share)).toBe(share);
  });

  it("keeps shared, bot-root, and absolute paths at the Team root", () => {
    expect(resolveBotWorkspacePath("team", "bot-1", "shared/brief.md")).toBe("shared/brief.md");
    expect(resolveBotWorkspacePath("team", "bot-1", "bots/bot-2/result.md")).toBe(
      "bots/bot-2/result.md",
    );
    expect(resolveBotWorkspacePath("team", "bot-1", "/root-note.md")).toBe("root-note.md");
    expect(resolveBotWorkspacePath("team", "bot-1", "/shared/brief.md")).toBe("shared/brief.md");
  });

  it("treats a leading ~ as the workspace root", () => {
    expect(resolveBotWorkspacePath("team", "bot-1", "~")).toBe("");
    expect(resolveBotWorkspacePath("team", "bot-1", "~/notes/x.md")).toBe("notes/x.md");
    expect(resolveBotWorkspacePath("team", "bot-1", "~\\notes\\x.md")).toBe("notes/x.md");
    expect(resolveBotWorkspacePath("team", "bot-1", "~/shared/brief.md")).toBe("shared/brief.md");
    expect(resolveBotWorkspacePath("dedicated", "bot-1", "~/notes/x.md")).toBe("/notes/x.md");
    expect(resolveBotWorkspacePath("team", "bot-1", "~x/y")).toBe("bots/bot-1/~x/y");
    expect(() => resolveBotWorkspacePath("team", "bot-1", "~/../x")).toThrow(
      "Path escapes the computer workspace",
    );
  });

  it("keeps root paths for a listing requested under ~", () => {
    expect(displayBotWorkspacePath("team", "bot-1", "~/bots", "bots/bot-1")).toBe("bots/bot-1");
  });

  it("treats a leading /home/saygoru as the workspace root", () => {
    expect(resolveBotWorkspacePath("team", "bot-1", "/home/saygoru")).toBe("");
    expect(resolveBotWorkspacePath("team", "bot-1", "/home/saygoru/notes/x.md")).toBe("notes/x.md");
    expect(resolveBotWorkspacePath("team", "bot-1", String.raw`\home\saygoru\notes\x.md`)).toBe(
      "notes/x.md",
    );
    expect(resolveBotWorkspacePath("team", "bot-1", "/home/saygoru/shared/brief.md")).toBe(
      "shared/brief.md",
    );
    expect(resolveBotWorkspacePath("dedicated", "bot-1", "/home/saygoru/notes/x.md")).toBe(
      "/notes/x.md",
    );
    expect(resolveBotWorkspacePath("dedicated", "bot-1", "/home/saygoru")).toBe("/");
    expect(
      resolveBotWorkspacePath("dedicated", "bot-1", String.raw`\home\saygoru\notes\x.md`),
    ).toBe(String.raw`\notes\x.md`);
    expect(resolveBotWorkspacePath("team", "bot-1", "/home/saygorutest/file.txt")).toBe(
      "home/saygorutest/file.txt",
    );
    expect(() => resolveBotWorkspacePath("team", "bot-1", "/home/saygoru/../x")).toThrow(
      "Path escapes the computer workspace",
    );
  });

  it("keeps root paths for a listing requested under /home/saygoru", () => {
    expect(displayBotWorkspacePath("team", "bot-1", "/home/saygoru/bots", "bots/bot-1")).toBe(
      "bots/bot-1",
    );
  });

  it("presents the current bot folder as its home without hiding Team paths", () => {
    expect(displayBotWorkspacePath("team", "bot-1", "notes", "bots/bot-1/notes/result.txt")).toBe(
      "notes/result.txt",
    );
    expect(displayBotWorkspacePath("team", "bot-1", "shared", "shared/brief.md")).toBe(
      "shared/brief.md",
    );
    expect(displayBotWorkspacePath("team", "bot-1", "bots", "bots/bot-1")).toBe("bots/bot-1");
    expect(displayBotWorkspacePath("team", "bot-1", "/", "bots/bot-1")).toBe("bots/bot-1");
    expect(
      displayBotWorkspacePath("team", "bot-1", "bots/bot-1", "bots/bot-1/notes/result.txt"),
    ).toBe("bots/bot-1/notes/result.txt");
  });

  it("leaves Private Computer paths unchanged", () => {
    expect(resolveBotWorkspacePath("dedicated", "bot-1", "notes/result.txt")).toBe(
      "notes/result.txt",
    );
    expect(resolveBotWorkspaceCwd("dedicated", "bot-1", undefined)).toBeUndefined();
    expect(displayBotWorkspacePath("dedicated", "bot-1", "notes", "notes/result.txt")).toBe(
      "notes/result.txt",
    );
  });
});

describe("resolveBotUploadPath", () => {
  it("keeps team uploads in the controlling bot home or shared", () => {
    expect(resolveBotUploadPath("team", "bot-1", "notes.txt")).toBe("bots/bot-1/notes.txt");
    expect(resolveBotUploadPath("team", "bot-1", "shared/brief.md")).toBe("shared/brief.md");
    expect(() => resolveBotUploadPath("team", "bot-1", "bots/bot-2/secret.txt")).toThrow(
      /escapes the bot workspace/,
    );
  });
});
