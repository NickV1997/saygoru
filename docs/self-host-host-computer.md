# Access to the Linux server's desktop and terminal

An agent's sandbox and the server's own desktop are separate computers. Running
Saygoru in Docker does not expose the host. The host must connect as a paired
device, just like a computer running the Saygoru desktop app.

The Linux host service reuses the device gateway, terminal runner, screen driver,
and approvals. Each agent keeps its sandbox and receives `user_computer_shell`,
`user_computer_observe`, and `user_computer_act` when its owner's host is connected.
Host access is available for the owner's direct messages and handoffs between their agents
in the same space. Each handoff is checked against server-recorded run and message lineage
back to the owner's request. Routines, channel traffic, missing lineage, and other people's
messages do not inherit it. Terminal access and
screen control retain their existing approval requirements.

Pair the host with the owner's authenticated `POST /api/devices/pair` request,
using `{"name":"Server computer","platform":"linux"}`. Save the returned token
in a JSON file outside the repository, owned by the service user with mode `0600`:

```json
{
  "serverUrl": "http://127.0.0.1:5173",
  "token": "<token returned by device pairing>",
  "root": "/absolute/private/host-workspaces",
  "screenDriver": "/absolute/path/to/agent-desktop",
  "enabled": true
}
```

Run from the checkout with its dependencies installed:

```sh
mkdir -m 700 /absolute/private/host-workspaces
node --import tsx packages/adapters/src/cli/host-computer.ts --config /private/host.json
```

The service makes an outbound authenticated connection; it opens no host listener.
Use HTTPS except for a loopback server. Run it as the signed-in desktop user,
never root. A systemd user service inherits the desktop session's `DISPLAY`,
`XAUTHORITY`, and session bus environment. Install the pinned screen driver used
by the desktop app, verifying both archive and executable checksums from
`SCREEN_DRIVER_RELEASES` in `apps/desktop/src/host-screen.ts`.

Screen control currently requires X11. For Wayland, use the desktop app's portal
permission flow. Omit `screenDriver` for terminal-only access. Set `enabled` to
`false`, stop the service, or revoke the device to stop host access. The private
configuration is checked before every operation. Never commit it or its token.

When agents need to copy projects out of Docker, the service user also needs
access to the Docker socket. A user manager started before the account joined
the `docker` group keeps its old groups. Activate that existing membership with
`sg docker -c '<host service command>'` in the service's `ExecStart`, and use
`sg docker -c 'docker info >/dev/null'` as an `ExecStartPre` check. Keep
`Restart=on-failure` so the connector recovers after a restart; it also reconnects
automatically when the Saygoru server becomes available again. This group grants
control of Docker, so configure it only for a host whose owner authorized that access.

An agent uses a paired computer only when it is chosen in that agent's settings, even when
it is the owner's only one. A run keeps the computer it
selected at startup, so send a new message after connecting or changing devices.
