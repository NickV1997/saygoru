import {
  disabledBuiltinToolSet,
  FLEET_TOOL_NAMES,
  FLEET_WRITE_TOOL_NAMES,
} from "@saygoru/contracts";
import { isBackgroundRunTrigger, isOwnerStartedRun } from "@saygoru/core";
import { builtinAgentTools } from "./builtin-tools.js";
import { selectCloudAgentTools } from "./cloud-agent-tools-select.js";
import { selectMemoryTools } from "./memory-tools.js";
import { filterImageReturningComputerTools } from "./model-vision.js";
import { TEAM_BRIDGE_TOOL_NAMES } from "./run-tools-team-bridge.js";
import { USER_COMPUTER_SCREEN_TOOLS } from "./run-tools-user-computer.js";
import {
  filterBuiltinToolsForRun,
  filterBuiltinToolsForThread,
} from "./schedule-tools.js";

export const READ_ONLY_AGENT_TOOLS = new Set([
  "x_read_post",
  "x_read_feed",
  "arc_finance",
  "arc_market",
  "arc_discovery",
  "read_finances",
  "read_agent_memory",
  "computer_observe",
  "list_files",
  "team_computer_list",
  "list_child_routines",
  "list_fleet",
  "read_file",
  "read_history",
  "search_history",
  "request_takeover",
  "run_subagent",
  "task_catalog",
  "recall_memory",
  "schedule_list",
  "scratchpad_list",
  "board_tickets",
  "ticket_get",
  "skill_read",
  "web_search",
  "web_fetch",
  "browser_snapshot",
  "list_secrets",
  "cloud_agent_status",
  "purchase_status",
]);

/** Offered only to a user who connected a wallet. */
const PURCHASE_TOOL_NAMES = new Set([
  "request_purchase",
  "purchase_status",
  "paid_request",
]);

export const BUILTIN_AGENT_TOOL_NAMES = new Set(
  builtinAgentTools.map((tool) => tool.name),
);

const FLEET_TOOL_NAMES_SET: ReadonlySet<string> = new Set(FLEET_TOOL_NAMES);

/** Tools that reveal, create, administer or contact a peer. */
export const PEER_TOOL_NAMES = new Set<string>([
  ...FLEET_TOOL_NAMES,
  "spawn_bot",
  "archive_bot",
  "message_bot",
  "handoff_to_bot",
  "connect_agent",
  "respond_agent_connection",
  "message_agent",
]);

export const FLEET_WRITE_TOOL_NAMES_SET: ReadonlySet<string> = new Set(
  FLEET_WRITE_TOOL_NAMES,
);

/**
 * The creation intro asks what the bot is for and records the answer on its own profile.
 * It must not act (shell, computer, scheduling, spawning another bot, ...) before the user
 * has said what it is for. Answering its question resumes it as the user's turn, with
 * every tool (see commitAnswerRunInput).
 */
const CREATED_RUN_TOOL_NAMES = new Set(["ask_user", "update_bot"]);

/**
 * The setup Wizard only sets up the app: it creates and organizes bots and connects apps.
 * It never gets work tools (computer, files, memory, messaging) or connector tools.
 */
export const WIZARD_TOOL_NAMES: ReadonlySet<string> = new Set([
  "ask_user",
  "connect_app",
  "pair_team_computer",
  "add_mcp_server",
  "spawn_bot",
  "list_fleet",
  "create_group",
  "organize_bot",
  "create_child_routine",
  "list_child_routines",
  "update_child_routine",
  "set_child_instructions",
  "set_child_bot_model",
  "web_search",
  "web_fetch",
]);

/** Every built-in the Wizard is not offered: never mentioned in its instructions, refused if called. */
export const WIZARD_DISABLED_BUILTIN_TOOLS: readonly string[] = [
  ...BUILTIN_AGENT_TOOL_NAMES,
].filter((name) => !WIZARD_TOOL_NAMES.has(name));

export function selectBuiltinToolsForRun(options: {
  wizardComputerPairing?: boolean;
  ticketBoardEnabled?: boolean;
  phoneCallsEnabled?: boolean;
  historyRetrievalEnabled?: boolean;
  graphicalToolsAllowed: boolean;
  /** Page browser tools need a graphical computer (Chrome), not model vision. */
  pageBrowserAllowed?: boolean;
  groupId: string | null;
  trigger: string;
  semanticMemoryEnabled: boolean;
  /** The configured provider can forget individual facts. */
  semanticMemoryForgets?: boolean;
  cloudAgentEnabled?: boolean;
  /** The run's user connected a payment wallet. */
  paymentWalletEnabled?: boolean;
  resumeAccess?: boolean;
  arcAccess?: boolean | "scheduled";
  plaidAccess?: boolean;
  xAccess?: "public" | "user";
  mediaImagesEnabled?: boolean;
  mediaVideoEnabled?: boolean;
  messagingChannelRun: boolean;
  /** Hanging up is only offered to a turn the caller spoke on a live call. */
  voiceCall?: boolean;
  /** Built-in names this bot turned off. Unknown names are ignored. */
  disabledBuiltinTools?: readonly string[];
  fleetManagement?: boolean;
  /** A follow-up run whose source message the user wrote. */
  followUpFromUser?: boolean;
  /** An owner-authorized run has its assigned host connected (see userComputerOwnerForRun). */
  userComputer?: boolean;
  /** On its own computer and allowed to reach the owner's Team Computer. */
  teamComputerBridge?: boolean;
}) {
  const disabled = disabledBuiltinToolSet(options.disabledBuiltinTools);
  const ownerStartedRun = isOwnerStartedRun(
    options.trigger,
    Boolean(options.followUpFromUser),
  );
  return selectCloudAgentTools(
    selectMemoryTools(
      filterBuiltinToolsForRun(
        filterBuiltinToolsForThread(
          filterPageBrowserTools(
            filterImageReturningComputerTools(
              builtinAgentTools,
              options.graphicalToolsAllowed,
            ),
            options.pageBrowserAllowed ?? options.graphicalToolsAllowed,
          ),
          options.groupId,
        ),
        options.trigger,
      ),
      options.semanticMemoryEnabled,
      Boolean(options.semanticMemoryForgets),
    ),
    Boolean(options.cloudAgentEnabled),
  ).filter(
    (tool) =>
      !disabled.has(tool.name) &&
      (tool.name !== "pair_team_computer" ||
        options.wizardComputerPairing === true) &&
      (!tool.name.startsWith("x_") ||
        (!!options.xAccess &&
          (tool.name !== "x_publish_post" || options.xAccess === "user"))) &&
      (!["get_uploaded_resume", "save_resume"].includes(tool.name) ||
        options.resumeAccess === true) &&
      (!["arc_finance", "arc_market", "arc_discovery", "arc_propose"].includes(
        tool.name,
      ) ||
        (((options.arcAccess === true && ownerStartedRun) ||
          (options.arcAccess === "scheduled" &&
            options.trigger === "routine")) &&
          !options.groupId &&
          !options.messagingChannelRun)) &&
      (tool.name !== "read_finances" ||
        (options.plaidAccess &&
          !options.groupId &&
          !options.messagingChannelRun)) &&
      (options.trigger !== "created" ||
        CREATED_RUN_TOOL_NAMES.has(tool.name)) &&
      (!FLEET_TOOL_NAMES_SET.has(tool.name) ||
        (Boolean(options.fleetManagement) && ownerStartedRun)) &&
      (tool.name !== "save_shared_memory" ||
        (ownerStartedRun && !options.groupId)) &&
      (ownerStartedRun ||
        (tool.name !== "update_preferences" && tool.name !== "feedback")) &&
      (options.paymentWalletEnabled || !PURCHASE_TOOL_NAMES.has(tool.name)) &&
      (options.mediaImagesEnabled || tool.name !== "generate_image") &&
      (options.mediaVideoEnabled || tool.name !== "generate_video") &&
      (options.ticketBoardEnabled ||
        (tool.name !== "board_tickets" && !tool.name.startsWith("ticket_"))) &&
      (!isBackgroundRunTrigger(options.trigger) ||
        ![
          "message_user",
          "message_bot",
          "handoff_to_bot",
          "message_agent",
          "generate_image",
          "generate_video",
        ].includes(tool.name)) &&
      // A team meeting belongs to everyone in it: no single agent hangs it up.
      ((options.voiceCall && !options.groupId) || tool.name !== "end_call") &&
      (options.userComputer ||
        (tool.name !== "user_computer_shell" &&
          !USER_COMPUTER_SCREEN_TOOLS.has(tool.name))) &&
      (options.teamComputerBridge || !TEAM_BRIDGE_TOOL_NAMES.has(tool.name)) &&
      // Already on a call, or reached through a messaging channel that cannot ring.
      ((options.phoneCallsEnabled &&
        !options.groupId &&
        !options.voiceCall &&
        !options.messagingChannelRun &&
        !isBackgroundRunTrigger(options.trigger)) ||
        tool.name !== "call_user") &&
      (options.historyRetrievalEnabled ||
        !["search_history", "read_history"].includes(tool.name)) &&
      (!options.messagingChannelRun ||
        (![
          "read_agent_memory",
          "remember",
          "save_shared_memory",
          "save_memory",
          "recall_memory",
          "forget_memory",
          "task_catalog",
          "board_tickets",
        ].includes(tool.name) &&
          !tool.name.startsWith("scratchpad_") &&
          !tool.name.startsWith("ticket_"))),
  );
}

export const PAGE_BROWSER_TOOL_NAMES = new Set([
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
]);

export function filterPageBrowserTools<T extends { name: string }>(
  tools: T[],
  pageBrowserAllowed: boolean,
): T[] {
  if (pageBrowserAllowed) return tools;
  return tools.filter((tool) => !PAGE_BROWSER_TOOL_NAMES.has(tool.name));
}

/** The fleet tools this run was offered, the same decision as tool selection. */
export function offeredFleetTools(
  tools: readonly { name: string }[],
): string[] {
  return tools
    .map((tool) => tool.name)
    .filter((name) => FLEET_TOOL_NAMES_SET.has(name));
}
