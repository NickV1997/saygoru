# Saygoru Agent

A self-hosted web workspace for specialized AI agents. Create agents with your own instructions, bring them into shared conversations, and give them a persistent computer for terminal work. It runs on the Pi agent runtime, with a worker, a PostgreSQL database and a sandbox supervisor.

Built on top of Rakazo.

## Install on Linux or macOS

Use your regular user account. Download and extract the source from GitHub or clone it with the HTTPS URL under **Code**. Open a terminal in the folder containing `install.sh`. Keep this folder in place after installation because the service runs from it.

```bash
./install.sh --check
./install.sh
```

The check reports missing prerequisites and exits with a nonzero status if anything needs attention. Run the second command to install. The installer can help set up Git, Node.js 24, pnpm 9.15.0, and Docker with Compose. The first run downloads dependencies and builds a Linux computer image for agents. On macOS, finish Docker Desktop setup when it opens. On Linux, joining the Docker group gives your account root-level control over the host. Review the prompts before using `--yes`, which accepts package installation, system changes and login-service prompts. It never opts you into open agent networking.

By default, the installer sets up a background service and opens the desktop app. Choose **This computer** and create your account. For browser access only, use `./install.sh --no-app`. To run in a terminal without a service, use `./install.sh --foreground` and keep the terminal open. The installer prints the web address, normally http://127.0.0.1:5173.

You can explore without a model. To get replies, [connect a provider or local model](docs/self-host-models.md). Provider charges may apply.

### Keep the local installation private

New installs allow one signup. Create that account on your computer before sharing access. Existing configuration is preserved, so check `SIGNUPS_ENABLED` when upgrading. Use `false` for an existing private workspace or see [account settings](docs/self-host-accounts.md) for multiple users. Keep the web service on loopback. Remote desktop connections require HTTPS.

Agent computers require verified network restrictions by default. Chat works without an agent computer. On Linux, follow [network isolation](docs/self-host-docker-computers.md#restricted-computer-egress) to enable computer tasks. Docker Desktop on macOS cannot apply those Linux host rules. For trusted tasks only, the installer offers a choice to allow access to the Mac and local network. On a fresh install you can also use `./install.sh --allow-open-egress`. For an existing installation, set `SANDBOX_COMPUTER_EGRESS=open` in `.env` and restart the service only if you accept that access. Use an isolated Linux host for untrusted work.

New local backups are encrypted. Keep a secure copy of the original `.env` separate from the backups. Losing `ENCRYPTION_KEY` prevents recovery. See [backup and restore](docs/self-host-backups.md) and [production deployment](docs/self-host-production.md).

### Manual setup and recovery

With Node.js 24, pnpm 9.15.0, Docker Engine 26 or later and the Compose plugin installed, run these commands from a fresh checkout.

```bash
pnpm install --frozen-lockfile
node scripts/setup-env.mjs
pnpm sandbox:build
pnpm db:up
pnpm dev
```

- If Docker fails, start it and verify that `docker info` and `docker compose version` work as your regular user. After a Linux group change, signing out and back in may help.
- If the database cannot start, check that port 54328 is free. If you change `POSTGRES_HOST_PORT`, update both database URLs in `.env` too.
- If the app build fails, open the printed browser URL and retry with `pnpm desktop:install`.
- The installer uses the code already in your checkout. Select and review the release you want in Git, then rerun `./install.sh`. It preserves credentials. For manual updates, skip credential generation.

For the separate Compose deployment, see [self-hosting](docs/self-host.md).

## Your first agent

1. Choose **Create your workspace**, register, then connect your model or choose **Set up later** to enter the Wizard.
2. Choose **Connect a model** to configure the provider that will power your agents. See [model configuration](docs/self-host-models.md) for provider and local endpoint options.
3. Describe your agent to the Wizard, or choose **Create agent manually** to save its name and instructions before connecting a model.
4. Create another agent, then use the sidebar create menu to start a group and select its members. Send work to the group or directly to an agent. Docker provides the agent computer for shell and file tasks.

The source-checkout Compose stack is also available via `pnpm compose:up` after generating .env. Stop the development launcher before switching stacks. See [self-hosting](docs/self-host.md) for runtime configuration.

## License

Apache 2.0. [License](LICENSE) and [upstream notices](NOTICE).

## Team computers

To run agents on assigned Linux or macOS laptops and access one workspace from either laptop's web address, follow [the two-laptop setup](docs/team-computers.md).

## Keep it running

Saygoru runs on your own computer, so your agents work while that computer is on. The installer sets this up; to do it by hand (Linux or macOS):

```bash
pnpm service:install
```

It starts at login, restarts if it crashes, backs up every night at 3:30 (keeping the last 14 in `backups/`), and checks its health every two minutes. If something breaks, such as the server, agents not picking up work, a missed backup or low disk space, the health check can send a notification. After changing the code, restart it to rebuild: `systemctl --user restart saygoru` on Linux, `launchctl kickstart -k gui/$(id -u)/dev.saygoru` on a Mac. Logs: `journalctl --user -u saygoru -f` on Linux, `~/Library/Logs/Saygoru/saygoru.log` on a Mac. To remove the service: `scripts/install-service.sh --uninstall`. On a Mac, keep Docker Desktop's "Start when you sign in" setting on; Saygoru opens Docker if it isn't running.

## Desktop app

Saygoru also comes as a desktop app (`apps/desktop`, Electron). It opens the Saygoru running on this computer in its own window, with a Dock or taskbar badge, native notifications, dictation, and sign-in through your browser. It can also connect to a Saygoru on another computer.

The installer sets it up for you. To build and install it again by hand (on a Mac it goes in Applications, on Linux in your app menu):

```bash
pnpm desktop:install
```

On first launch, choose **This computer**. The app finds Saygoru through its service (or `SAYGORU_HOME`) and starts the service if it is stopped. If the private token that lets the app recognise your Saygoru is missing from `.env`, the app adds it and restarts Saygoru once. Closing the app never stops Saygoru. To run it from the source tree instead, use `pnpm desktop`. The Mac app built here is signed for that Mac only.
