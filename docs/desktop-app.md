# Desktop app

The desktop app for Mac and Linux (Windows builds too) opens the same Saygoru as the web in its own
window, with a Dock or taskbar badge, native notifications and dictation.

## Install

`./install.sh` installs it for you. To build and install it again from this repository, run
`pnpm desktop:install`: on a Mac it goes in Applications, on Linux in your app menu. Installers to
give to other people come from `pnpm --filter @saygoru/desktop release` and need signing; the
Linux AppImage needs FUSE 2.

## Choose a server

The first time it opens, the app asks which server to use:

- **This computer**: open the Saygoru installed on this computer by `./install.sh`. The app finds it
  through its service (systemd on Linux, launchd on a Mac) and starts it if it is stopped. If
  Saygoru isn't installed yet, the app says how to install it.
- **Existing instance**: connect to a Saygoru server you or your team already run. Enter its
  **Server address** and choose **Check connection**.

To switch later, use **Change Saygoru Server…** in the app menu (Cmd+Shift+K, or Ctrl+Shift+K on
Windows and Linux).

> [!NOTE]
> Saygoru on this computer keeps running after you quit the app, so routines still run. The app
> never stops it; `scripts/install-service.sh --uninstall` removes the service.

## Let bots use this computer

The desktop app can give bots access to the computer it runs on, to run commands and work with your
files.

- With **This computer**, the app asks **Where should bots run?** Choose **Docker** to keep bots in
  their own isolated computers, or **Use this Mac** (**Use this computer** on Windows and Linux) to
  let them work directly on yours. **Computer Access…** in the app menu changes this later, and
  **Revoke Local Computer Access** turns it off.
- With any server, turn on **Let bots use this computer** in **Settings → General** under
  **Computers**. Your computer then shows as **Connected** or **Offline** there.

Either way, the app asks **Allow bots to use this computer?** before access is granted. See
[The bot's computer](./computer.md#use-your-own-computer).

> [!WARNING]
> With **Use this Mac**, bots can run commands without asking. Don't choose it for a server other
> people use.

## Updates

Run `./install.sh` again: it updates Saygoru and rebuilds the app.

## Shortcuts

Windows and Linux use Ctrl where macOS uses Cmd. The desktop app lists them in its menus.

- Cmd+N: create a bot, group or space.
- Cmd+K: open the command menu to jump to any bot.
- Cmd+1 to Cmd+9 (desktop app): open one of the first nine bots in the sidebar.
- Ctrl+Tab / Ctrl+Shift+Tab (desktop app): switch to the next or previous bot.
- Cmd/Ctrl+Shift+Down / Cmd/Ctrl+Shift+Up (browser): switch to the next or previous bot.
- Cmd+[ / Cmd+] (Alt+Left / Alt+Right on Windows and Linux, desktop app): go back or forward.
- Cmd+F (desktop app): search.
- Cmd+B: show or hide the sidebar.
- Cmd+, (desktop app): open Settings.
- Esc in the message box: stop the bot's reply.
- Typing anywhere outside a text field starts a message.

The dock icon shows a badge count of unread chats.
