import { parseArgs } from "node:util";
import { agentDesktopCli, createAgentDesktopHostScreen } from "../agent-desktop-host-screen.js";
import { prepareHostDeviceRoot, readHostDeviceConfig } from "../host-device-config.js";
import { startUserDeviceClient } from "../user-device-client.js";

try {
  const { values } = parseArgs({ options: { config: { type: "string" } } });
  if (!values.config) throw new Error("Pass --config with a private host connection file.");
  if (process.platform !== "linux" && process.platform !== "darwin")
    throw new Error("This host service requires macOS or Linux.");
  const file = values.config;
  const config = await readHostDeviceConfig(file);
  if (config.screenDriver && process.platform !== "linux")
    throw new Error("Standalone macOS connections support terminal work only.");
  if (!config.enabled) throw new Error("Host connection is disabled.");
  await prepareHostDeviceRoot(config.root);
  if (
    config.screenDriver &&
    (process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === "wayland")
  )
    throw new Error("Use the Saygoru desktop app for Wayland screen permissions.");
  const screen = config.screenDriver
    ? createAgentDesktopHostScreen({
        platform: "linux",
        run: agentDesktopCli({
          command: async () => config.screenDriver!,
          platform: "linux",
          home: config.root,
        }),
        selfPid: process.pid,
        fullControl: {},
      })
    : undefined;
  let stopping = false;
  const close = async () => {
    if (stopping) return;
    stopping = true;
    client.close();
    await screen?.close();
  };
  const client = startUserDeviceClient({
    ...config,
    screen,
    // Recheck local consent for every operation. A replacement credential needs a restart.
    authorize: async () => {
      const current = await readHostDeviceConfig(file);
      return (
        current.enabled &&
        current.token === config.token &&
        current.serverUrl === config.serverUrl &&
        current.root === config.root
      );
    },
    onRevoked: () => {
      void close();
    },
  });
  process.on("SIGTERM", () => {
    void close();
  });
  process.on("SIGINT", () => {
    void close();
  });
  process.stdout.write("Connecting host computer.\n");
} catch {
  process.stderr.write(
    "Host connection could not start. Check its private configuration and desktop session.\n",
  );
  process.exitCode = 1;
}
