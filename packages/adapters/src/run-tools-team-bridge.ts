import path from "node:path";
import { resolveBotWorkspacePath } from "./computer-support.js";
import type { RunContext } from "./run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import {
  type BridgeFile,
  findTeamComputer,
  hostCollect,
  hostExisting,
  hostList,
  hostWrite,
  sandboxCollect,
  type TeamComputer,
  teamRelativePath,
} from "./team-computer-bridge.js";

export const TEAM_BRIDGE_TOOL_NAMES = new Set([
  "team_computer_list",
  "copy_from_team_computer",
  "copy_to_team_computer",
]);

function team(ctx: RunContext): Promise<TeamComputer> {
  return findTeamComputer({
    prisma: ctx.deps.prisma,
    sandbox: ctx.deps.sandbox,
    spaceId: ctx.bot.spaceId,
    userId: ctx.bot.userId,
    context: ctx.context,
  });
}

function problem(error: unknown): { error: string } {
  const message = error instanceof Error ? error.message : String(error);
  if (/ENOENT|not found|404/i.test(message))
    return { error: "Nothing at that path on the Team Computer." };
  return { error: message };
}

function ownPath(ctx: RunContext, raw: string): string {
  return resolveBotWorkspacePath(ctx.computer.mode, ctx.bot.id, raw, ctx.computer.projectRoot);
}

function totals(files: readonly BridgeFile[]) {
  return files.reduce((sum, file) => sum + file.content.byteLength, 0);
}

export const teamBridgeTools: ToolHandlers = {
  async team_computer_list(ctx: RunContext, call: ToolCall) {
    const target = await team(ctx);
    if ("error" in target) return call.finish(target);
    const requested = String(call.args.path ?? "");
    try {
      const relative = teamRelativePath(requested, target.kind);
      const entries =
        target.kind === "host"
          ? await hostList(target.root, relative)
          : (await ctx.deps.sandbox.listFiles(target.ref, relative, ctx.context)).map((entry) => ({
              path: entry.path,
              kind: entry.kind,
              size: entry.size,
            }));
      return call.finish({
        teamComputer: target.kind === "host" ? "the owner's Desktop" : "the shared Team Computer",
        path: relative || ".",
        entries: entries.slice(0, 500),
        ...(entries.length > 500 ? { truncated: entries.length - 500 } : {}),
      });
    } catch (error) {
      return call.finish(problem(error));
    }
  },

  async copy_from_team_computer(ctx: RunContext, call: ToolCall) {
    const target = await team(ctx);
    if ("error" in target) return call.finish(target);
    const source = String(call.args.path ?? "").trim();
    if (!source)
      return call.finish({ error: "Give the path of a file or folder on the Team Computer." });
    try {
      const relative = teamRelativePath(source, target.kind);
      if (!relative)
        return call.finish({ error: "Pick a file or folder, not the whole Team Computer." });
      const files =
        target.kind === "host"
          ? await hostCollect(target.root, relative)
          : await sandboxCollect(ctx.deps.sandbox, target.ref, relative, ctx.context);
      if (!files.length) return call.finish({ error: "That folder is empty." });
      const destination = String(call.args.to ?? "").trim() || "from-team";
      const own = await ctx.computer.get("tool", call.name);
      ctx.computer.checkpoint.markDirty();
      for (const file of files) {
        await ctx.deps.sandbox.writeFile(
          own,
          {
            path: ownPath(ctx, path.posix.join(destination, file.relative)),
            content: file.content,
          },
          ctx.context,
        );
      }
      return call.finish({
        copied: files.length,
        bytes: totals(files),
        to: path.posix.join(destination, path.posix.basename(relative)),
        files: files.slice(0, 50).map((file) => path.posix.join(destination, file.relative)),
      });
    } catch (error) {
      return call.finish(problem(error));
    }
  },

  async copy_to_team_computer(ctx: RunContext, call: ToolCall) {
    const target = await team(ctx);
    if ("error" in target) return call.finish(target);
    const source = String(call.args.path ?? "").trim();
    if (!source)
      return call.finish({ error: "Give the path of a file or folder on your computer." });
    const overwrite = call.args.overwrite === true;
    try {
      const own = await ctx.computer.get("tool", call.name);
      const files = await sandboxCollect(ctx.deps.sandbox, own, ownPath(ctx, source), ctx.context);
      if (!files.length) return call.finish({ error: "Nothing to copy at that path." });
      const requested = String(call.args.to ?? "").trim();
      // A sandbox Team Computer keeps shared work under shared/.
      const destination = requested
        ? teamRelativePath(requested, target.kind)
        : target.kind === "host"
          ? ""
          : "shared";
      if (target.kind === "host" && !overwrite) {
        const taken = await hostExisting(
          target.root,
          files.map((file) => path.posix.join(destination, file.relative)),
        );
        if (taken.length) {
          return call.finish({
            error: `Already on the Team Computer: ${taken.slice(0, 5).join(", ")}${taken.length > 5 ? ` and ${taken.length - 5} more` : ""}. Pick another "to", or set overwrite if replacing them is what the user wants.`,
          });
        }
      }
      for (const file of files) {
        const relative = path.posix.join(destination, file.relative);
        if (target.kind === "host") await hostWrite(target.root, relative, file.content, overwrite);
        else
          await ctx.deps.sandbox.writeFile(
            target.ref,
            { path: relative, content: file.content },
            ctx.context,
          );
      }
      const top = path.posix.join(destination, files[0]!.relative.split("/")[0]!);
      return call.finish({
        copied: files.length,
        bytes: totals(files),
        to: target.kind === "host" ? `~/Desktop/${top}` : top,
      });
    } catch (error) {
      return call.finish(problem(error));
    }
  },
};
