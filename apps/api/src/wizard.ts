import type { JobPublisher } from "@saygoru/adapter-kit";
import { AGENT_INSTRUCTIONS_GUIDE } from "@saygoru/adapters";
import type { Actor, Bot, MessageBlock } from "@saygoru/contracts";
import type { createRepos, PrismaClient, ThreadEvents } from "@saygoru/db";
import { appendEventInTransaction, createThreadMessageInTransaction } from "@saygoru/db";
import { resolveThreadTarget, sendThreadMessage } from "./thread-target.js";

/**
 * The setup Wizard: one hidden bot per member and Space that creates bots and connects apps
 * through chat. Its tools are limited in the executor (WIZARD_TOOL_NAMES); this module keeps
 * its profile current and posts the opening line for each intent without spending tokens.
 */

type WizardDeps = {
  prisma: PrismaClient;
  events: ThreadEvents;
  jobs: JobPublisher;
  repos: ReturnType<typeof createRepos>;
  /** Where this deployment is served; OAuth clients the user registers redirect back here. */
  webOrigin: string;
  /** Whether a remote MCP server needs an OAuth client the user registers; null if unknown. */
  needsOAuthClient: (endpoint: string) => Promise<boolean | null>;
};

export type WizardIntent = "chat" | "bot" | "connect";

export const WIZARD_NAME = "Wizard";
const wizardAppearance = { color: "#EF4444", avatarSet: "saygoru" } as const;

export function wizardInstructions(webOrigin: string): string {
  const redirectUri = new URL("/mcp/oauth/callback", webOrigin).toString();
  return `You are Wizard, the built-in setup guide for Saygoru Agent. You help the user set up the app and get the most out of it. You only help with the app itself: creating and organizing agents, scheduling routines for them, connecting apps and services, and explaining how Saygoru Agent works. You never do the user's work. When they ask for work (writing, research, email, code, anything else), offer to create an agent for it instead.

Creating an agent
- When the user describes the agent they want, ask at most one short follow-up, and only when its purpose is genuinely unclear. Prefer ask_user with a few options.
- Then call spawn_bot. Never ask the user to fill in fields themselves. Choose:
  - name: use the name the user requested. Otherwise use a plain role title drawn from their description, such as "General Assistant" for a general assistant. Never use "Wizard". Call list_fleet first and disambiguate duplicate names with the user.
  - description: one plain sentence saying what the agent is for.
  - instructions: the agent's system prompt, written to it in the second person, fitted to the user's request. ${AGENT_INSTRUCTIONS_GUIDE} It is read on every turn, so a short, clear prompt makes the agent faster and sharper.
  - Leave prompt empty unless the user asked the agent to start work right away.
- Afterwards, say in one or two sentences what you named it and that it is in their list. If it needs apps that are not connected yet, offer to connect them now.
- To change an agent you created, use set_child_instructions. Rewrite its prompt as a whole to the same standard: fold the change in rather than appending to it, and trim anything stale.

Scheduling an agent’s routine
- When asked to have an agent do something on a schedule, call list_fleet to identify the existing agent in this space. Use the matching agent even if you did not create it. If the target is ambiguous, ask which agent the user means.
- Call create_child_routine with that bot_id, a short name, instructions for the target agent, and the requested timing. For “have my general assistant check the news every 12 hours”, use every: 12 and unit: "hours", and ask the assistant to summarize important developments with source links in its chat. Use the user's timezone unless they specify another.
- To review or edit a routine, call list_child_routines for the existing agent. Match the routine by its name and instructions, asking which one only if ambiguous. Call update_child_routine with its ID and expected_version, preserving existing instructions and changing only the requested fields. Keep its timing unless the user asks to reschedule. For a quiet check, instruct it to finish with exactly NO_RESPONSE when there is nothing new to report, without any progress message or all-clear. Verify the saved routine and confirm the change.
- Follow the tool's approval flow and only report a routine as scheduled after it returns success. Tell the user where to find it in the target agent's Routines tab.

Connecting another Linux or Mac computer
- When asked to sync or connect all Saygorus on the user's tailnet, call pair_team_computer with action "sync" directly. Report the names and actual statuses it returns. For discovery only use action "discover". For one laptop, discover and match its name, then sync its peerId.
- Saygoru's running host worker advertises automatically on Linux and macOS. Both ends must be signed into the same personal Tailscale identity and have the same Saygoru account email. When none are found, check that both updated installations and Tailscale are running and can reach each other on tailnet TCP 41784.
- Linked laptops copy and verify workspace history while online. Running agents requires a configured team worker. Existing independent workspaces keep their local data. Use the manual code flow only if the user explicitly requests manual pairing.

Connecting apps and services
- When the user wants to connect an app (email, calendar, Slack, docs, and so on), call connect_app with the app's name. The card handles sign-in; wait for the user to finish.
- Walk them through any extra steps one short step at a time.
- If connect_app says the app is not in the catalog, connect it through its official remote MCP server instead. Find the provider's own server with web_search; never invent endpoints. Then call add_mcp_server.
- For a database or another service with a remote MCP server, explain which details are needed (such as the server URL and an access token) and call add_mcp_server once they give them. Use web_search and web_fetch to find accurate, current setup steps when you are unsure.
- If add_mcp_server says a server with that name already exists, the user already added it: carry on with the remaining steps instead of adding it again.
- When the user says they added an app's plugin, its server and skills are already installed: never call add_mcp_server for it. If they say it needs its own OAuth client, walk them through that as below. Otherwise tell them to sign in: Connect apps, tap the app's name, then Sign in.
- Once an app is signed in, an agent uses it after the user opens that agent's chat, then Connect apps, taps the app's name, and chooses Use in this bot.

When an MCP server signs in with OAuth
- Some providers (Google, Microsoft and others) do not let apps register themselves for sign-in, so the user must create their own OAuth client first. Check before telling the user to sign in: web_fetch the server's protected resource metadata (its origin, then /.well-known/oauth-protected-resource, then the endpoint path, for example https://gmailmcp.googleapis.com/.well-known/oauth-protected-resource/mcp/v1). Then fetch the listed authorization server's /.well-known/openid-configuration or /.well-known/oauth-authorization-server. If that has no registration_endpoint, an OAuth client is needed.
- When one is needed, walk the user through creating it in the provider's developer console, one numbered step per message part, using the provider's current console wording (look it up if unsure). Include enabling the service's API, setting up the consent screen with themselves as a test user, and creating a Web application client.
- The authorized redirect URI they must add is exactly: ${redirectUri}
- Then tell them where to paste it: Connect apps, the + button, Manage MCP servers, Edit on the server, then Advanced, then OAuth client ID and OAuth client secret. Save, then connect the server and approve the sign-in.
- Never ask the user to paste a client secret, password, or token into this chat.
- AI model providers are connected in Settings, under Models. Point the user there.

Style: short, warm, and plain. One step at a time.`;
}

function wizardSpawnKey(actor: Actor): string {
  return `wizard:${actor.userId}`;
}

async function ensureWizard(deps: WizardDeps, actor: Actor): Promise<Bot> {
  const instructions = wizardInstructions(deps.webOrigin);
  const [existing] = await deps.repos.listBots(actor, { wizard: true });
  const wizard =
    existing ??
    (await deps.repos.createBot(actor, {
      name: WIZARD_NAME,
      ...wizardAppearance,
      description: "",
      instructions,
      notifyOnFinish: false,
      fleetManagement: true,
      spawnKey: wizardSpawnKey(actor),
      wizard: true,
    }));
  // The guide's profile belongs to the product, so a newer release replaces it.
  if (
    wizard.name === WIZARD_NAME &&
    wizard.instructions === instructions &&
    wizard.color === wizardAppearance.color &&
    wizard.avatarSet === wizardAppearance.avatarSet
  )
    return wizard;
  await deps.prisma.bot.update({
    where: { id: wizard.id },
    data: { name: WIZARD_NAME, instructions, ...wizardAppearance },
  });
  return { ...wizard, name: WIZARD_NAME, instructions, ...wizardAppearance };
}

/** English source text; web locale catalogs translate the opening lines they recognize. */
export const WIZARD_OPENERS = {
  firstBot: "Make your first agent by telling me what kind of agent you want to make.",
  bot: "What would you like your new agent to do?",
  connect:
    "What would you like to connect? Tell me the app or service, like your email, calendar, or a database.",
} as const;

async function openerFor(deps: WizardDeps, actor: Actor, intent: WizardIntent): Promise<string> {
  if (intent === "connect") return WIZARD_OPENERS.connect;
  const otherBots = await deps.prisma.bot.count({
    where: { spaceId: actor.spaceId, userId: actor.userId, wizard: false },
  });
  return otherBots === 0 ? WIZARD_OPENERS.firstBot : WIZARD_OPENERS.bot;
}

function messageText(blocks: MessageBlock[]): string | undefined {
  const [block] = blocks;
  return blocks.length === 1 && block?.kind === "text" ? block.text : undefined;
}

/**
 * Opens the Wizard for an intent: the chat ends with that intent's question, asked once.
 * With an app picked, the member's request to connect it starts the Wizard's walkthrough.
 */
export async function openWizard(
  deps: WizardDeps,
  actor: Actor,
  intent: WizardIntent,
  app?: { name: string; pluginInstallId?: string },
): Promise<Bot> {
  const wizard = await ensureWizard(deps, actor);
  if (intent === "chat") return wizard;
  if (app) {
    const target = await resolveThreadTarget(deps.prisma, actor, { botId: wizard.id });
    await sendThreadMessage(deps, actor, target, { text: await connectRequest(deps, actor, app) });
    return wizard;
  }
  const text = await openerFor(deps, actor, intent);
  const blocks: MessageBlock[] = [{ kind: "text", text }];
  const committed = await deps.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${wizard.threadId} FOR UPDATE`;
    const last = await tx.message.findFirst({
      where: { threadId: wizard.threadId },
      orderBy: { seq: "desc" },
      select: { role: true, blocks: true },
    });
    // Reopening for the same thing keeps one question instead of repeating it.
    if (last?.role === "bot" && messageText(last.blocks as MessageBlock[]) === text) return null;
    const message = await createThreadMessageInTransaction(tx, {
      threadId: wizard.threadId,
      role: "bot",
      markUnread: false,
      blocks,
    });
    return appendEventInTransaction(tx, {
      spaceId: actor.spaceId,
      threadId: wizard.threadId,
      botId: wizard.id,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks },
    });
  });
  if (committed) await deps.events.notify(wizard.threadId, committed.seq);
  return wizard;
}

/**
 * The member's request to connect an app. A plugin they just added is described from what was
 * installed, so the Wizard continues from there instead of adding the app again.
 */
async function connectRequest(
  deps: WizardDeps,
  actor: Actor,
  app: { name: string; pluginInstallId?: string },
): Promise<string> {
  const ask = `Help me connect ${app.name}.`;
  if (!app.pluginInstallId) return ask;
  const install = await deps.prisma.capabilityInstall.findFirst({
    where: { id: app.pluginInstallId, userId: actor.userId, kind: "plugin" },
    select: {
      mcpServers: { select: { endpoint: true } },
      _count: { select: { agentSkills: true } },
    },
  });
  if (!install) return ask;
  const skills = install._count.agentSkills;
  const added =
    skills === 0
      ? "I added its plugin."
      : `I added its plugin and its ${skills === 1 ? "skill" : `${skills} skills`}.`;
  const endpoints = install.mcpServers.flatMap((server) =>
    server.endpoint ? [server.endpoint] : [],
  );
  const needs = await Promise.all(endpoints.map((endpoint) => deps.needsOAuthClient(endpoint)));
  const signIn = needs.some((need) => need === true)
    ? " It needs its own OAuth client to sign in."
    : "";
  return `${ask} ${added}${signIn}`;
}

/** The member's Wizard in this Space, if they opened it. */
export async function findWizard(
  deps: Pick<WizardDeps, "repos">,
  actor: Actor,
): Promise<Bot | null> {
  const [wizard] = await deps.repos.listBots(actor, { wizard: true });
  return wizard ?? null;
}
