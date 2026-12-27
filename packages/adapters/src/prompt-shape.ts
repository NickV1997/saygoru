import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/pi-ai";
import { getLogger } from "@saygoru/logging";
import { estimateTextTokens } from "./context-selection.js";

const fingerprint = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 8);

/**
 * What one model request is made of, in estimated tokens, with fingerprints of the parts that
 * should not change between turns. When `system` or `tools` differs from the previous turn's,
 * the model server cannot reuse its cache and reads the whole prompt again.
 */
export function promptShape(ctx: Context) {
  const system = ctx.systemPrompt ?? "";
  const tools = JSON.stringify(ctx.tools ?? []);
  const messages = ctx.messages ?? [];
  return {
    systemTokens: estimateTextTokens(system),
    toolCount: ctx.tools?.length ?? 0,
    toolTokens: estimateTextTokens(tools),
    messageCount: messages.length,
    messageTokens: estimateTextTokens(JSON.stringify(messages)),
    system: fingerprint(system),
    tools: fingerprint(tools),
    firstMessage: fingerprint(JSON.stringify(messages[0] ?? null)),
  };
}

/**
 * Logs each request's shape. With SAYGORU_PROMPT_DUMP_DIR set, the full request is written
 * there as well, for reading what the agent was actually given.
 */
export function recordPromptShape(ctx: Context, request: { runId?: string; model: string }) {
  try {
    getLogger().info("model.request.shape", {
      runId: request.runId,
      model: request.model,
      ...promptShape(ctx),
    });
    const dir = process.env.SAYGORU_PROMPT_DUMP_DIR;
    if (!dir) return;
    const file = join(dir, `${Date.now()}-${request.runId ?? "run"}.json`);
    void mkdir(dir, { recursive: true })
      .then(() =>
        writeFile(
          file,
          JSON.stringify(
            {
              model: request.model,
              systemPrompt: ctx.systemPrompt,
              tools: ctx.tools,
              messages: ctx.messages,
            },
            null,
            2,
          ),
        ),
      )
      .catch(() => undefined);
  } catch {
    // Diagnostics never get in the way of a turn.
  }
}
