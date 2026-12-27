# Try a shared workspace on two Linux laptops

Use the same Saygoru checkout on both laptops. One coordinator owns the account, PostgreSQL database, API, sandbox service, and workspace storage. Each laptop can serve a web address and run a team worker. A phone can use either web address. The laptop serving a page and the laptop executing an agent can be different.

This deployment is for **computers administered by the workspace operator**. The worker process uses deployment credentials to run existing agents and tools. Give those credentials only to machines you trust to administer the deployment. A pairing file identifies one account and computer. Downloading it never grants access to PostgreSQL or the deployment's encryption keys.

## 1. Choose the workspace

Keep the installation that already contains your agents as the coordinator. For a first trial this can be Lenovo A. Keep it awake. For access while either laptop sleeps, the coordinator must run on a separate available host. Existing independent installations have separate databases. Joining a computer preserves those databases and does not merge accounts with matching email addresses.

Back up the coordinator. Update it to this revision, generate its Prisma client, apply migrations with its existing environment, and restart its API and worker together. Older workers do not understand device placement. The migration starts recording new history; the normal application reads existing agents and messages immediately.

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:migrate
```

## 2. Give each laptop a web address

Set the coordinator's canonical `WEB_ORIGIN`, `BETTER_AUTH_URL` and `API_URL` to its normal HTTPS web origin. List the other laptop web origins in the **coordinator API** environment and restart it. Use exact origins you operate, for example:

```dotenv
SAYGORU_TEAM_WEB_ORIGINS=https://lenovo-b.example.com,https://mac.example.com
```

Lenovo A can serve the coordinator web app directly. On each additional laptop, run the supplied Caddy configuration with its own DNS name pointing at that laptop. The upstream must be the coordinator's **web** address, including the web app, RPC, and socket routes. Use an HTTPS hostname for which Caddy can obtain a certificate, or your existing private HTTPS ingress.

```sh
SAYGORU_LAPTOP_HOST=lenovo-b.example.com \
SAYGORU_WORKSPACE_UPSTREAM=https://lenovo-a.example.com \
caddy run --config infra/compose/Caddyfile.team-computer --adapter caddyfile
```

Use a different hostname for each computer. Sign in to the same account and select the same space at each URL. Browser sessions and passkeys are origin-specific. Use password sign-in for the first two-host trial. If a laptop is asleep, use another reachable URL.

## 3. Sync your computers from Wizard chat

Start updated Saygoru and Tailscale on both Lenovos. Open the private Wizard chat in the workspace that already has your agents and say **“Sync all Saygorus over my tailnet.”** You can do this from your phone. Wizard finds the running installations, links eligible laptops to this workspace and reports the result for each one. Use **“Find my computers”** for discovery alone. Repeat the sync request when another laptop comes online.

The host worker listens on its Tailscale IPv4 address on TCP 41784. Both devices must be personally owned by the same Tailscale identity, have the same Saygoru owner email, and be able to reach each other on that port. Shared and tagged nodes are skipped. The host worker needs access to the Tailscale CLI and daemon. In a multi-account install, set `SAYGORU_LOCAL_TEAM_OWNER_ID` to designate the computer owner. Set `SAYGORU_TAILNET_DISCOVERY=0` to disable automatic discovery on that installation.

The laptop where you make the request is the coordinator. Each linked installation saves its enrollment and checks for new account history about every 15 seconds. Repeating the request keeps the same enrollment. Independent databases keep their existing agents and conversations. Section 2 configures the shared web addresses and section 4 configures running agents on an enrolled laptop.

For manual pairing on TCP 41783, the existing `./install.sh --pair` command and Wizard code flow are also available.

### Manual enrollment

1. On Lenovo A, open **Account settings → Computers → Connect computer**.
2. Enter a distinct name, select **Linux**, and download the pairing file.
3. Repeat on Lenovo B. Each worker needs its own pairing file. When adding the Mac, select **macOS**.
4. On each laptop, store its file privately, outside the checkout.

```sh
mkdir -p -m 700 "$HOME/.config/saygoru"
install -m 600 "$HOME/Downloads/saygoru-computer.json" "$HOME/.config/saygoru/computer.json"
```

Treat the downloaded copy as a credential. **Remove** in Computers revokes the enrollment. Re-enroll with a new file if it is lost. Revoking a device stops new claims immediately. A running worker checks for revocation at its next heartbeat.

## 4. Start the team workers

Prepare a private worker environment file per laptop, using the existing coordinator's **runtime** database login and existing worker configuration. Use a private network or SSH forwarding to reach PostgreSQL. The migration-owner login is unnecessary. For a source installation whose coordinator exposes PostgreSQL on loopback port 5433 and the sandbox supervisor on loopback port 7091, this example forwards both from Lenovo B:

```sh
ssh -NT -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:15433:127.0.0.1:5433 \
  -L 127.0.0.1:17091:127.0.0.1:7091 operator@lenovo-a
```

Use the actual ports reported by your coordinator. A Compose supervisor may be reachable only inside Compose; publish it on coordinator loopback or use your deployment's private service network. Keep the tunnel running. In the worker environment file, adapt these values:

```dotenv
DATABASE_URL=postgres://office_app:REPLACE_WITH_RUNTIME_PASSWORD@127.0.0.1:15433/saygoru
REALTIME_DATABASE_URL=postgres://office_app:REPLACE_WITH_RUNTIME_PASSWORD@127.0.0.1:15433/saygoru
WAKEUP_DRIVER=graphile
AGENT_RUNTIME=pi
SANDBOX_PROVIDER=docker
SANDBOX_SUPERVISOR_URL=http://127.0.0.1:17091
SANDBOX_SUPERVISOR_TOKEN=REPLACE_WITH_EXISTING_SUPERVISOR_TOKEN
ENCRYPTION_KEY=REPLACE_WITH_EXISTING_DEPLOYMENT_KEY
DATA_DIR=/absolute/path/to/shared/saygoru-data
```

Match the coordinator worker's content encryption, model provider, secret store and integration settings. All workers must see the same agent homes and artifacts, using the same mounted data directory or configured shared object storage. Use the normal local service addresses for a worker on the coordinator itself. A private workspace lives on the configured sandbox provider. Local files on a laptop's host OS use Saygoru's separate paired-computer tools and approvals. See [storage](self-host-storage.md) and [host computer access](self-host-host-computer.md).

After saving the file as `~/.config/saygoru/worker.env` with mode `0600`, run on each enrolled laptop:

```sh
SAYGORU_TEAM_ENV="$HOME/.config/saygoru/worker.env" \
SAYGORU_TEAM_ENROLLMENT="$HOME/.config/saygoru/computer.json" \
./install.sh --team-computer
```

Leave this process running while the computer is available for work. This installer mode starts the team worker and uses the operator-supplied database configuration. The coordinator continues to handle scheduled maintenance.

## 5. Test placement from your phone

1. Sign in at the Lenovo A URL. In an agent's **Advanced → Computer → Runs on**, select Lenovo B and save.
2. Open the Lenovo B URL and check the same agent's assignment. Send a message and check the reply at both URLs.
3. Stop **only Lenovo B's worker**, leaving the coordinator up. Send another message to this agent. The run stays queued. Start B's worker again. It claims the run and the reply appears in the shared chat.
4. Assign a second agent to A and repeat. A change of assignment applies to newly created runs. Already queued runs and retries retain their original assignment. Cancel an outstanding run and send a new message to move that work.

## What is synchronized

PostgreSQL is the authority for shared account data. The web app reads this data through the same API at each web address. A transaction that records a pairing, revocation, agent creation, editing, assignment or deletion, durable chat and memory changes, or a run status transition also appends a block to that account's history. Temporary chat messages and runs are excluded. Message blocks record a digest. They do not copy the message text or pairing tokens.

Each block records its sequence and the SHA-256 hash of the previous block. Each laptop keeps a verified SQLite copy under `.saygoru-history/<device-id>/` beside its enrollment file. It checks the saved chain at startup, verifies overlap with the coordinator, and catches up while online. An operator restoring the coordinator to an older backup must reconcile that restore with saved laptop histories. A divergence is reported rather than silently rewriting the existing copy. This is a single-authority ledger. Independent offline editing, peer consensus, and restoring the full workspace from the ledger are outside this implementation.
