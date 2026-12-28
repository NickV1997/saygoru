import { mkdir } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { JobPublisher, JobWorkerHost } from "@saygoru/adapter-kit";
import {
  ComposioConnector,
  IntegrationProviderSettings,
  unwrapEnvFromKeyManager,
} from "@saygoru/adapters";
import { phoneCallSettings } from "@saygoru/core";
import { loadRootEnv } from "@saygoru/core/node/load-root-env";
import { stopOnShutdownSignals } from "@saygoru/core/node/shutdown-signals";
import { proposeArc, readArcDiscovery, readArcFinance, readArcMarket } from "../../api/src/arc.js";
import { startWorkerHealth, watchEventLoopStalls } from "./health.js";
import { createWorkerSecretStore } from "./secret-store.js";
import { startTailnetDiscovery } from "./tailnet-discovery.js";
import { loadTeamRunner } from "./team-runner.js";

if (!process.env.SAYGORU_TEAM_ENROLLMENT) loadRootEnv();
await unwrapEnvFromKeyManager();

import {
  auditLogConfig,
  ChatSdkMessagingSurface,
  CodexCatalogCache,
  contentKeyProviderFromEnv,
  createAgentHomeStore,
  createArtifactStore,
  createAuditLogReconciler,
  createBackgroundJobHandlers,
  createCloudAgentConnection,
  createConnectorStack,
  createDeadJobPruner,
  createIdleComputerSweeper,
  createJobReconciler,
  createMessagingContextLoader,
  createPaymentWalletProvider,
  createPostgresReconciliationLeadership,
  createProductAnalytics,
  createReservedGraphileJobWorkerHost,
  createRunExecutor,
  createRunSandbox,
  createRunSecretWriter,
  createTicketChangeNotifier,
  createWebProvider,
  databaseCapacityBackoffMs,
  GraphileJobPublisher,
  homeStorageSweeper,
  InMemoryJobQueue,
  InstalledConnectorProvider,
  installedMessaging,
  isComposioEnabled,
  isMessagingSurfaceEnabled,
  isPipedreamEnabled,
  McpConnector,
  McpOAuthBroker,
  mcpStdioOptionsFromEnv,
  messagingEnvFromProcess,
  messagingPlatformsFromEnv,
  PiAgentRuntime,
  PipedreamConnector,
  PostgresRealtimeFanout,
  pipedreamConfigFromEnv,
  RunJobPublisher,
  RunStarter,
  RunWorkerHost,
  reconcileCloudAgents,
  reconcileComputerUpdates,
  reconcilePurchases,
  resolveDeploymentModel,
  resolvePiSessionRoot,
  resolveSandboxProvider,
  ScriptedAgentRuntime,
  SpaceMemoryProviderResolver,
  sandboxProviderOptionsFromEnv,
  shutdownPiTelemetry,
  UserDevices,
  userDeviceForwardSecret,
  withRunWorker,
  withSecretPersistence,
} from "@saygoru/adapters";
import { resolveEncryptionKey, resolveSupervisorToken, uploadSizeFromEnv } from "@saygoru/core";
import {
  createBoardEvents,
  createDb,
  createSecurityEventPruner,
  createThreadEvents,
  describeRowSecurity,
  installAuditEventStore,
  installSecurityEventStore,
  isPoolCheckoutTimeout,
  isTooManyDatabaseConnections,
  parsePositiveInteger,
  rowSecurityWarning,
  runAsSystem,
  securityEventRetentionDays,
  verifyContentKeys,
} from "@saygoru/db";
import { SERVICE_NAMES } from "@saygoru/logging";
import { createRootLogger } from "@saygoru/logging/axiom";
import { MarkdownMemoryStore } from "@saygoru/memory";

const logger = createRootLogger(SERVICE_NAMES.worker);

async function main() {
  const stopStallWatch = watchEventLoopStalls();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const poolMax = parsePositiveInteger(process.env.DB_POOL_MAX, 8);
  // Three queue listeners and reconciliation leadership hold connections. Leave
  // room for job queries and transactions instead of starting a stalled worker.
  if (process.env.WAKEUP_DRIVER !== "memory" && poolMax < 6)
    throw new Error("DB_POOL_MAX must be at least 6 for the Graphile worker");
  // Prisma, queue publishing, the three queue listeners and reconciliation
  // leadership share one bounded pool rather than opening a pool per component.
  // A larger max competes for Postgres max_connections (53300).
  const created = createDb(databaseUrl, {
    poolMax,
    applicationName: "saygoru-worker",
    keyProvider: contentKeyProviderFromEnv(),
  });
  const { pool } = created;
  let { prisma } = created;
  const runnerFile = process.env.SAYGORU_TEAM_ENROLLMENT;
  const teamRunner = runnerFile ? await loadTeamRunner(prisma, runnerFile) : undefined;
  if (teamRunner && process.env.WAKEUP_DRIVER === "memory")
    throw new Error("Team workers require the shared PostgreSQL wakeup driver.");
  const rowSecurity = rowSecurityWarning(await describeRowSecurity(prisma));
  if (rowSecurity) logger.warn(rowSecurity);
  const realtime = new PostgresRealtimeFanout({
    connectionString: process.env.REALTIME_DATABASE_URL ?? databaseUrl,
    publisher: pool,
  });
  const secrets = await createWorkerSecretStore(process.env, realtime);
  if (secrets.describe().capabilities.degraded)
    logger.warn("Secret storage degraded; encrypted credentials remain available");
  prisma = withSecretPersistence(prisma, secrets);
  installSecurityEventStore(prisma);
  installAuditEventStore(prisma);
  const unreadableMasterKeys = await verifyContentKeys(prisma);
  if (unreadableMasterKeys.length)
    logger.error("Stored space keys need master keys that are not configured", undefined, {
      masterKeyIds: unreadableMasterKeys,
    });
  const analytics = createProductAnalytics();
  const events = createThreadEvents(prisma, realtime, {
    analytics,
    runSecretWriter: createRunSecretWriter(secrets),
  });
  const ticketBoardEnabled = process.env.TICKET_BOARD_ENABLED === "true";
  const boardEvents = createBoardEvents(realtime);
  const dataDir = process.env.DATA_DIR ?? "./data";
  const runtime =
    process.env.AGENT_RUNTIME === "scripted"
      ? new ScriptedAgentRuntime()
      : new PiAgentRuntime({ sessionRoot: resolvePiSessionRoot(dataDir) });
  // Same resolver the API uses, so both processes agree on provider, model and key.
  const { key: deploymentModelKey, configured: deploymentModelConfigured } =
    resolveDeploymentModel();
  const sandboxProvider = resolveSandboxProvider(process.env);
  const sandbox = await createRunSandbox(sandboxProvider, {
    ...sandboxProviderOptionsFromEnv(process.env),
    supervisorUrl: process.env.SANDBOX_SUPERVISOR_URL ?? "http://127.0.0.1:7091",
    supervisorToken: sandboxProvider === "docker" ? resolveSupervisorToken(process.env) : undefined,
    dataDir,
    prisma,
  });
  const allowPrivateEndpoint = process.env.MCP_ALLOW_PRIVATE_ENDPOINT === "true";
  const mcpOAuth = new McpOAuthBroker(prisma, secrets, {}, allowPrivateEndpoint);
  const mcpStdio = {
    stdioEnabled: process.env.MCP_STDIO_ENABLED === "true",
    allowedCommands: (process.env.MCP_STDIO_ALLOWED_COMMANDS ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  };
  const mcp = new McpConnector(
    prisma,
    secrets,
    {
      ...mcpStdio,
      ...mcpStdioOptionsFromEnv(process.env),
      events,
      allowPrivateEndpoint,
    },
    mcpOAuth,
  );
  const pipedreamConfig = pipedreamConfigFromEnv({
    pipedreamClientId: process.env.PIPEDREAM_CLIENT_ID,
    pipedreamClientSecret: process.env.PIPEDREAM_CLIENT_SECRET,
    pipedreamProjectId: process.env.PIPEDREAM_PROJECT_ID,
    pipedreamEnvironment: process.env.PIPEDREAM_ENVIRONMENT,
    encryptionKey: resolveEncryptionKey(process.env),
  });
  const pipedream = isPipedreamEnabled(pipedreamConfig)
    ? new PipedreamConnector(pipedreamConfig)
    : undefined;
  // Never poll inbound here: Telegram allows a single getUpdates consumer,
  // and that is the API process, which owns the inbound sink.
  const messagingPlatforms = messagingPlatformsFromEnv(messagingEnvFromProcess(process.env)).filter(
    (platform) => platform.provider !== "slack" || !process.env.SLACK_CLIENT_ID,
  );
  const legacyMessaging = isMessagingSurfaceEnabled(messagingPlatforms, {
    deploymentModelConfigured,
    openSignup: process.env.MESSAGING_OPEN_SIGNUP === "true",
  })
    ? new ChatSdkMessagingSurface(messagingPlatforms)
    : undefined;
  const integrationSettings = new IntegrationProviderSettings(
    prisma,
    secrets,
    resolveEncryptionKey(process.env),
    {
      composio: isComposioEnabled(process.env.COMPOSIO_API_KEY)
        ? new ComposioConnector({ apiKey: process.env.COMPOSIO_API_KEY })
        : undefined,
      pipedream,
    },
  );
  const installedConnectors = new InstalledConnectorProvider(
    prisma,
    secrets,
    {},
    allowPrivateEndpoint,
  );
  const stack = createConnectorStack(undefined, [
    installedConnectors,
    ...integrationSettings.providers(),
    mcp,
  ]);
  if (!teamRunner) integrationSettings.warmDirectories();
  const memoryProviders = new SpaceMemoryProviderResolver(prisma, secrets);
  const home = createAgentHomeStore(dataDir, prisma);
  if (!teamRunner)
    void home.removeStaleStaging().catch((error) => logger.error("home staging cleanup", error));
  const artifacts = createArtifactStore(dataDir, prisma);
  const shutdown = new AbortController();
  const inMemoryJobs = process.env.WAKEUP_DRIVER === "memory" ? new InMemoryJobQueue() : undefined;
  const runs = new RunStarter(realtime, { signal: shutdown.signal });
  const jobs: JobPublisher =
    inMemoryJobs ?? new RunJobPublisher(prisma, new GraphileJobPublisher(pool, prisma), runs);
  const { messaging } = installedMessaging(
    prisma,
    secrets,
    {
      slackClientId: process.env.SLACK_CLIENT_ID,
      slackClientSecret: process.env.SLACK_CLIENT_SECRET,
      slackSigningSecret: process.env.SLACK_SIGNING_SECRET,
      apiUrl: process.env.API_URL,
    },
    legacyMessaging,
    jobs,
  );
  const ticketChanges = createTicketChangeNotifier({
    boardEvents,
    jobs,
    prisma,
    ticketBoardEnabled,
  });
  // One provider instance so emulator launches and polls share the same Map.
  const cloudAgent = createCloudAgentConnection();
  const paymentWallet = await createPaymentWalletProvider();
  const executor = createRunExecutor({
    proposeArc,
    readArcDiscovery,
    readArcFinance,
    readArcMarket,
    teamRunner,
    maxUploadSizeBytes: uploadSizeFromEnv(process.env),
    prisma,
    runtime,
    // Live per-account Codex catalog; never refreshes or writes credentials.
    codexCatalog: new CodexCatalogCache(),
    sandbox,
    memory: new MarkdownMemoryStore(prisma),
    memoryProviders,
    home,
    artifacts,
    connector: stack.connector,
    connectors: stack.connector,
    listConnectedPluginSlugs: async (userId) => {
      const provider = await integrationSettings.resolve("composio");
      if (!provider) return [];
      return provider.listConnectedExternalIds({
        userId,
        spaceId: "",
        operationId: "connections.sync",
        traceId: "connections.sync",
        signal: AbortSignal.timeout(15_000),
      });
    },
    secrets: [
      deploymentModelKey ?? "",
      process.env.COMPOSIO_API_KEY ?? "",
      process.env.CURSOR_API_KEY ?? "",
      process.env.TYPESAFE_API_KEY ?? "",
    ].filter(Boolean),
    secretStore: secrets,
    mcpAllowPrivateEndpoint: process.env.MCP_ALLOW_PRIVATE_ENDPOINT === "true",
    deploymentModelKey,
    deploymentModelConfigured,
    dataDir,
    jobs,
    events,
    onTicketChange: ticketChanges,
    ticketBoardEnabled,
    ...phoneCallSettings(process.env),
    messaging: messaging ? createMessagingContextLoader(prisma) : undefined,
    web: createWebProvider(),
    cloudAgent,
    // Device sockets live in an API process; the worker forwards to whichever one holds it.
    userDevices:
      process.env.USER_DEVICES_ENABLED === "false"
        ? undefined
        : new UserDevices({
            prisma,
            forwardSecret: userDeviceForwardSecret(resolveEncryptionKey(process.env)),
          }),
    paymentWallet,
    shutdownSignal: shutdown.signal,
  });

  const runHost = new RunWorkerHost(prisma, realtime, runs, { pool, teamRunner });
  let history: ReturnType<typeof import("./team-history.js").openTeamHistory> | undefined;
  if (teamRunner && runnerFile) {
    const directory = resolve(dirname(runnerFile), ".saygoru-history", teamRunner.deviceId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const { openTeamHistory } = await import("./team-history.js");
    history = openTeamHistory(resolve(directory, "history.sqlite"), teamRunner.userId);
    await history.sync(prisma, shutdown.signal);
  }
  const jobHost: JobWorkerHost = teamRunner
    ? runHost
    : (inMemoryJobs ??
      withRunWorker(
        runHost,
        createReservedGraphileJobWorkerHost(pool, {
          concurrency: parsePositiveInteger(process.env.GRAPHILE_WORKER_CONCURRENCY, 4),
        }),
      ));

  const jobHandlers = createBackgroundJobHandlers({
    executor,
    prisma,
    sandbox,
    home,
    artifacts,
    jobs,
    events,
    // Deploys run the old and new worker side by side, and every container runs node as the same pid.
    workerId: `${teamRunner?.deviceId ?? hostname()}:${process.pid}`,
    runtime,
    secretStore: secrets,
    memoryProviders,
    deploymentModelKey,
    deploymentModelConfigured,
    messaging,
    cloudAgent,
    paymentWallet,
  });
  const reconciler = createJobReconciler({
    prisma,
    jobs,
    events,
    leadership: createPostgresReconciliationLeadership(pool),
    reconcileCloudAgents: () => reconcileCloudAgents({ prisma, jobs, cloudAgent }),
    reconcilePurchases: () => reconcilePurchases({ prisma, jobs, paymentWallet }),
    reconcileComputerUpdates: () => reconcileComputerUpdates({ prisma, jobs }),
    reconcileSecurityEventRetention: createSecurityEventPruner(
      prisma,
      securityEventRetentionDays(),
    ),
    reconcileAuditLog: createAuditLogReconciler(prisma, auditLogConfig()),
    reconcileHomeStorage: homeStorageSweeper(home),
    reconcileIdleComputers: createIdleComputerSweeper({ prisma, jobs }),
    reconcileDeadJobs: inMemoryJobs ? undefined : createDeadJobPruner(pool),
  });
  const stopDiscovery =
    !teamRunner &&
    ["linux", "darwin"].includes(process.platform) &&
    process.env.SAYGORU_TAILNET_DISCOVERY !== "0"
      ? startTailnetDiscovery(prisma, (error) =>
          logger.warn("Tailnet workspace sync unavailable", {
            reason: error instanceof Error ? error.name : "unknown",
          }),
        )
      : undefined;
  let stopHealth: (() => Promise<void>) | undefined;
  let stopping = false;
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(heartbeat);
    shutdown.abort();
    stopStallWatch();
    try {
      await stopDiscovery?.();
      await stopHealth?.();
      await reconciler.stop();
      await jobHost.stop();
      await jobs.close();
      await secrets.close();
      await realtime.close();
      await mcp.close();
      await installedConnectors.close();
      await prisma.$disconnect().catch(() => undefined);
      await pool.end().catch(() => undefined);
      history?.close();
    } finally {
      await analytics?.flush();
      await shutdownPiTelemetry();
      await logger.flush({ timeoutMs: 2_000 });
    }
  };
  stopOnShutdownSignals(stop);
  // graphile-worker fires completeJob()/failJobs() without awaiting them. When
  // pool.connect() then hits Postgres 53300 or a saturated pool's checkout timeout,
  // that rejection is unhandled. Exiting on 53300 is a crash loop: Docker restarts
  // the process before Postgres has reaped the old backends. Exiting on a checkout
  // timeout aborts every active run over one transient stall. Stay up on those
  // rejections only — do not resume after uncaughtException (Node leaves the
  // process in an undefined state).
  process.on("uncaughtException", (error) => {
    logger.error("uncaughtException", error);
    void stop().finally(() => process.exit(1));
  });
  process.on("unhandledRejection", (reason) => {
    logger.error("unhandledRejection", reason);
    if (isTooManyDatabaseConnections(reason) || isPoolCheckoutTimeout(reason)) return;
    void stop().finally(() => process.exit(1));
  });

  // Direct runs may already be active while the scheduler waits for capacity.
  // Keep retrying without exiting; the handlers above drain them on shutdown.
  for (let attempt = 0; !stopping; attempt += 1) {
    try {
      await jobHost.start(jobHandlers);
      break;
    } catch (error) {
      if (stopping) return;
      if (!isTooManyDatabaseConnections(error)) {
        await stop();
        throw error;
      }
      logger.error("worker job host start waiting on database capacity", error);
      await sleep(databaseCapacityBackoffMs(attempt), undefined, { signal: shutdown.signal }).catch(
        () => undefined,
      );
    }
  }
  if (stopping) return;
  if (teamRunner) {
    const beat = async () => {
      if (stopping) return;
      try {
        await history?.sync(prisma, shutdown.signal);
        const updated = await prisma.userDevice.updateMany({
          where: { id: teamRunner.deviceId, tokenHash: teamRunner.tokenHash, revokedAt: null },
          data: { runnerSeenAt: new Date() },
        });
        if (!updated.count) {
          await stop();
          return;
        }
      } catch (error) {
        if (stopping) return;
        logger.error("team computer heartbeat or history sync failed", error);
        const { TeamHistoryIntegrityError } = await import("./team-history.js");
        if (error instanceof TeamHistoryIntegrityError) {
          await stop();
          return;
        }
      }
      if (!stopping) heartbeat = setTimeout(beat, 20_000);
    };
    await beat();
  } else {
    reconciler.start();
    stopHealth = startWorkerHealth(reconciler.lastCompletedAt);
  }

  logger.info("worker ready", { degraded: secrets.describe().capabilities.degraded ?? false });
}

// The worker only does cross-tenant work: job dispatch, reconcilers, leadership and
// realtime, all keyed by ids rather than a signed-in user. This is its one
// row-level security bypass; jobs re-enter it explicitly (see wakeup.ts).
runAsSystem("worker process", main).catch(async (error) => {
  logger.error("worker startup failed", error);
  await logger.flush({ timeoutMs: 2_000 });
  // jobHost.start retries 53300 without bound above, so a saturated Postgres at
  // that step does not reach here. Other startup failures still exit.
  process.exit(1);
});
