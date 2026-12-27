import path from "node:path";
import type { AgentToolExecutionResult, ProcessEvent } from "@saygoru/adapter-kit";
import type { MessageBlock } from "@saygoru/contracts";
import { botMessageContext, redactSecrets, sandboxCommandTimeoutMs } from "@saygoru/core";
import type { PrismaClient, Run } from "@saygoru/db";
import { z } from "zod";
import type { HostComputerEnvironment } from "./host-computer-protocol.js";
import type {
  HostScreenAction,
  HostScreenActResult,
  HostScreenObservation,
} from "./host-screen.js";
import { HOST_SCREEN_MAX_ACTIONS, hostScreenAction } from "./host-screen.js";
import { nativeShellCommandArgv } from "./native-shell.js";
import type { RunContext } from "./run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import {
  isRunningShellCommand,
  observeShellCommand,
  SHELL_STILL_RUNNING_NOTICE,
} from "./shell-command-stream.js";
import type { PinnedUserComputer } from "./user-computer-tools.js";
import {
  USER_COMPUTER_ACT_TOOL,
  USER_COMPUTER_OBSERVE_TOOL,
  USER_COMPUTER_SCREEN_TOOLS,
  USER_COMPUTER_SHELL_TOOL,
  USER_COMPUTER_TOOLS,
  userComputerAppName,
  userComputerArgument,
} from "./user-computer-tools.js";
import type { UserDeviceGateway } from "./user-device-protocol.js";

export type { PinnedUserComputer };
export {
  USER_COMPUTER_ACT_TOOL,
  USER_COMPUTER_OBSERVE_TOOL,
  USER_COMPUTER_SCREEN_TOOLS,
  USER_COMPUTER_SHELL_TOOL,
  USER_COMPUTER_TOOLS,
  userComputerAppName,
};

/**
 * The run owner's computer for this bot: connected or offline, removed since it was assigned, or
 * not chosen among several. Undefined when they have none paired.
 */
export type UserComputerState = "connected" | "offline" | "removed" | "unassigned" | undefined;

/**
 * Which of the owner's computers this run may use: only the one assigned to the bot. Pairing a
 * computer never hands it to bots that were not assigned it, so agents keep working where they
 * were, and an assigned one since removed means none: a run never lands on a computer the user
 * did not choose for that bot.
 */
export async function userComputerForRun(
  devices: Pick<UserDeviceGateway, "list">,
  owner: string,
  assignedDeviceId: string | null,
): Promise<{ state: UserComputerState; computer?: PinnedUserComputer }> {
  const paired = await devices.list(owner);
  const device = assignedDeviceId
    ? paired.find((candidate) => candidate.deviceId === assignedDeviceId)
    : undefined;
  if (!device) {
    if (assignedDeviceId) return { state: "removed" };
    return { state: paired.length ? "unassigned" : undefined };
  }
  return {
    state: device.connected ? "connected" : "offline",
    computer: { deviceId: device.deviceId, name: device.name },
  };
}

/**
 * Whose own computer this run may reach: the person whose message started it, when they own the
 * bot. Routines, webhooks, channels, other bots and other people's messages reach no one's.
 */
export function userComputerOwner(input: {
  trigger: string;
  sourceRole: string | undefined;
  messagingChannelRun: boolean;
  runUserId: string;
  botUserId: string;
}): string | undefined {
  if (input.trigger !== "user" && input.trigger !== "follow_up") return undefined;
  if (input.sourceRole !== "user" || input.messagingChannelRun) return undefined;
  return input.runUserId === input.botUserId ? input.runUserId : undefined;
}

interface HostAccessSource {
  role: string;
  threadId: string;
  botId?: string | null;
  runId?: string | null;
  blocks: unknown;
}

/** Follow server-recorded handoffs back to an owner request, never message text. */
export async function userComputerOwnerForRun(
  prisma: Pick<PrismaClient, "run" | "message">,
  input: {
    run: Pick<Run, "id" | "botId" | "threadId" | "spaceId" | "userId" | "trigger">;
    botUserId: string;
    messagingChannelRun: boolean;
    sourceMessage: HostAccessSource | null;
  },
): Promise<string | undefined> {
  const { run, botUserId, messagingChannelRun } = input;
  if (messagingChannelRun || run.userId !== botUserId) return;
  let current = { ...run, sourceMessage: input.sourceMessage };
  const visited = new Set<string>();
  for (;;) {
    if (visited.has(current.id)) return;
    visited.add(current.id);
    const source = current.sourceMessage;
    if (visited.size > 1 && source?.threadId !== current.threadId) return;
    const peerMessage = botMessageContext(
      Array.isArray(source?.blocks) ? (source.blocks as MessageBlock[]) : [],
    );
    if (
      !peerMessage &&
      userComputerOwner({
        trigger: current.trigger,
        sourceRole: source?.role,
        messagingChannelRun: false,
        runUserId: run.userId,
        botUserId,
      })
    )
      return run.userId;
    if (!source || source.threadId !== current.threadId) return;
    let parentRunId: string | null | undefined;
    let senderBotId: string | null | undefined;
    if (current.trigger === "follow_up" && source.role === "bot") {
      parentRunId = source.runId;
      senderBotId = source.botId;
    } else if (["bot_message", "follow_up"].includes(current.trigger) && source.role === "user") {
      const context = peerMessage;
      if (typeof context?.fromBotId !== "string" || typeof context.returnToMessageId !== "string")
        return;
      const outbound = await prisma.message.findUnique({
        where: { id: context.returnToMessageId },
        select: { role: true, botId: true, runId: true, blocks: true },
      });
      if (
        outbound?.role !== "bot" ||
        outbound.botId !== context.fromBotId ||
        !Array.isArray(outbound.blocks) ||
        !outbound.blocks.some(
          (block) =>
            block &&
            typeof block === "object" &&
            "kind" in block &&
            block.kind === "bot_message_sent" &&
            "toBotId" in block &&
            block.toBotId === current.botId,
        )
      )
        return;
      parentRunId = outbound.runId;
      senderBotId = outbound.botId;
    } else return;
    if (!parentRunId || !senderBotId) return;
    const parent = await prisma.run.findFirst({
      where: {
        id: parentRunId,
        botId: senderBotId,
        userId: run.userId,
        spaceId: run.spaceId,
        bot: { userId: run.userId, spaceId: run.spaceId, archivedAt: null },
      },
      select: {
        id: true,
        botId: true,
        threadId: true,
        spaceId: true,
        userId: true,
        trigger: true,
        sourceMessage: {
          select: { role: true, threadId: true, botId: true, runId: true, blocks: true },
        },
      },
    });
    if (!parent) return;
    current = parent;
  }
}

/**
 * The user's own computer always asks a person first, in every approval mode and whatever the
 * rules allow, until they choose "Allow in this space"; a block still refuses it. These tools run
 * only in owner requests and their verified handoffs (see userComputerOwnerForRun), so any effect past "intended" in
 * this space traces back to that approval. Each approval covers the one computer it named:
 * another computer, or the same one paired again, asks again. Screen control is approved per app.
 */
export async function userComputerGate(
  ctx: RunContext,
  blocked: boolean,
  name: string,
  args: Record<string, unknown>,
): Promise<"deny" | "allow" | "ask"> {
  if (blocked) return "deny";
  const { deps, run } = ctx;
  const deviceId = userComputerArgument(args)?.deviceId;
  if (!deviceId) return "ask";
  const where = {
    spaceId: run.spaceId,
    status: { in: ["approved", "executing", "completed", "uncertain"] },
    run: { userId: run.userId },
    // A single spoken request does not grant this device to future chats.
    OR: [{ reviewDecision: null }, { reviewDecision: { not: "voice_call" } }],
    request: { path: ["computer", "deviceId"], equals: deviceId },
  };
  if (!USER_COMPUTER_SCREEN_TOOLS.has(name)) {
    const allowed = await deps.prisma.externalEffect.findFirst({
      where: { ...where, kind: USER_COMPUTER_SHELL_TOOL },
      select: { id: true },
    });
    return allowed ? "allow" : "ask";
  }
  const app = userComputerAppName(args.app).toLowerCase();
  if (!app) return "ask";
  // Every screen action records an effect, so page through them rather than cap the search.
  let cursor: string | undefined;
  for (;;) {
    const page = await deps.prisma.externalEffect.findMany({
      where: { ...where, kind: { in: [...USER_COMPUTER_SCREEN_TOOLS] } },
      select: { id: true, request: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: SCREEN_APPROVAL_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (
      page.some(
        (effect) =>
          userComputerAppName((effect.request as { app?: unknown } | null)?.app).toLowerCase() ===
          app,
      )
    )
      return "allow";
    if (page.length < SCREEN_APPROVAL_PAGE) return "ask";
    cursor = page.at(-1)!.id;
  }
}

const SCREEN_APPROVAL_PAGE = 200;

/** The working directory on the user's computer: their home or a folder inside it. */
export function userComputerCwd(environment: HostComputerEnvironment, cwd: unknown): string {
  const paths = environment.platform === "win32" ? path.win32 : path.posix;
  const requested = typeof cwd === "string" ? cwd.trim() : "";
  if (!requested || requested === "~") return environment.home;
  const expanded = /^~[\\/]/.test(requested)
    ? paths.join(environment.home, requested.slice(2))
    : requested;
  const resolved = paths.resolve(environment.home, expanded);
  const relative = paths.relative(environment.home, resolved);
  if (relative === ".." || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative))
    throw new Error("cwd must be inside the user's home folder; cd elsewhere within the command");
  return resolved;
}

async function lastValue<T>(values: AsyncIterable<T>): Promise<T> {
  let result: { value: T } | undefined;
  for await (const value of values) result = { value };
  if (!result) throw new Error("no response");
  return result.value;
}

/**
 * The run's own computer, checked again at execution: the desktop can disconnect or be revoked
 * after the offer. It is never swapped for another of the user's computers.
 */
async function connectedUserComputer(ctx: RunContext, call: ToolCall) {
  const owner = ctx.source.userComputerOwner;
  const devices = ctx.deps.userDevices;
  const pinned = ctx.source.userComputer;
  // The approved call names the computer it was approved for; it must still be this run's.
  if (
    !owner ||
    !devices ||
    !pinned ||
    userComputerArgument(call.args)?.deviceId !== pinned.deviceId
  )
    return { error: "The user's computer is not available in this run." };
  const device = await devices.connected(owner, pinned.deviceId).catch(() => null);
  if (!device)
    return {
      error: `${pinned.name} is not connected. Ask the user to reconnect it to Saygoru.`,
    };
  return { owner, devices, deviceId: pinned.deviceId };
}

export async function userComputerShell(ctx: RunContext, call: ToolCall) {
  const { bot, runId } = ctx;
  const connected = await connectedUserComputer(ctx, call);
  if ("error" in connected) return call.finish({ error: connected.error });
  const { owner, devices, deviceId } = connected;
  const { signal } = ctx.context;
  const command = String(call.args.command ?? "");
  try {
    // The device only executes for a provisioned bot; provisioning is idempotent.
    await lastValue(
      devices.request(owner, { method: "provision", botId: bot.id, runId }, signal, deviceId),
    );
    const environment = await lastValue(
      devices.request<HostComputerEnvironment>(
        owner,
        { method: "environment", botId: bot.id, runId },
        signal,
        deviceId,
      ),
    );
    const observed = await observeShellCommand(
      devices.request<ProcessEvent>(
        owner,
        {
          method: "execute",
          botId: bot.id,
          runId,
          command: {
            argv: nativeShellCommandArgv(command, environment),
            cwd: userComputerCwd(environment, call.args.cwd),
            timeoutMs: sandboxCommandTimeoutMs(),
          },
        },
        signal,
        deviceId,
      ),
      { secrets: ctx.secrets },
    );
    if (!observed.completion) return call.finish(observed.result);
    void observed.completion.catch(() => undefined);
    const returned = await call.finish({ ...observed.result, notice: SHELL_STILL_RUNNING_NOTICE });
    if (isRunningShellCommand(returned)) call.observer?.onShellStillRunning?.(observed.completion);
    return returned;
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = redactSecrets(
      error instanceof Error ? error.message : "command failed",
      ctx.secrets,
    );
    return call.finish({ error: `The user's computer did not finish the command: ${reason}` });
  }
}

const screenActions = z.array(hostScreenAction).min(1).max(HOST_SCREEN_MAX_ACTIONS);

export function userComputerObserve(ctx: RunContext, call: ToolCall) {
  const query = typeof call.args.query === "string" ? call.args.query.trim() : "";
  return userComputerScreen(ctx, call, {
    method: "screenObserve",
    app: userComputerAppName(call.args.app),
    ...(query ? { query } : {}),
  });
}

export function userComputerAct(ctx: RunContext, call: ToolCall) {
  const actions = screenActions.safeParse(call.args.actions);
  if (!actions.success) {
    const issue = actions.error.issues[0];
    const where = issue?.path.length ? `actions.${issue.path.join(".")}: ` : "actions: ";
    return call.finish({ error: `${where}${issue?.message ?? "invalid"}` });
  }
  return userComputerScreen(ctx, call, {
    method: "screenAct",
    app: userComputerAppName(call.args.app),
    actions: actions.data,
  });
}

type ScreenRequest =
  | { method: "screenObserve"; app: string; query?: string }
  | { method: "screenAct"; app: string; actions: HostScreenAction[] };

/** The device gets the app name the approval card showed, never the raw argument. */
async function userComputerScreen(ctx: RunContext, call: ToolCall, request: ScreenRequest) {
  if (!request.app) return call.finish({ error: "app must name an app on the user's computer." });
  const connected = await connectedUserComputer(ctx, call);
  if ("error" in connected) return call.finish({ error: connected.error });
  const { owner, devices, deviceId } = connected;
  const { signal } = ctx.context;
  try {
    const value = await lastValue(
      devices.request<HostScreenObservation | HostScreenActResult>(
        owner,
        { ...request, botId: ctx.bot.id, runId: ctx.runId },
        signal,
        deviceId,
      ),
    );
    if (request.method === "screenObserve")
      return call.finish(screenToolResult(ctx, value as HostScreenObservation, "observed"));
    const acted = value as HostScreenActResult;
    const total = request.actions.length;
    const note = `completed ${acted.completed} of ${total} action${total === 1 ? "" : "s"}${
      acted.error ? `; stopped: ${redactSecrets(acted.error, ctx.secrets)}` : ""
    }`;
    return call.finish(
      acted.observation
        ? screenToolResult(ctx, acted.observation, note)
        : { completed: acted.completed, ...(acted.error ? { error: note } : {}) },
    );
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = redactSecrets(
      error instanceof Error ? error.message : "screen control failed",
      ctx.secrets,
    );
    return call.finish({ error: `The user's computer did not finish: ${reason}` });
  }
}

/** Only the window's name and size are stored; the rows and screenshot reach the model alone. */
function screenToolResult(
  ctx: RunContext,
  observation: HostScreenObservation,
  note: string,
): AgentToolExecutionResult {
  const image = ctx.computer.acceptsImages ? observation.image : undefined;
  const details = {
    app: observation.app,
    ...(observation.title ? { title: redactSecrets(observation.title, ctx.secrets) } : {}),
    ...(image ? { width: image.width, height: image.height } : {}),
  };
  return {
    kind: "agent_tool_result",
    content: [
      {
        type: "text",
        text: `${note}\n${JSON.stringify(details)}\n${redactSecrets(observation.tree, ctx.secrets)}`,
      },
      ...(image ? [{ type: "image" as const, data: image.data, mimeType: image.mimeType }] : []),
    ],
    details,
  };
}
