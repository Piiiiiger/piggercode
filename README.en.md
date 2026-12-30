<div align="center">
  <img src="apps/ui/sources/assets/images/logotype-dark@2x.png" alt="PiggerCode" width="360" />
  <p><b>Run Claude Code, Codex and Antigravity on your own machines and work with them from any browser</b></p>
  <p><a href="README.md">中文</a></p>
</div>

PiggerCode is self-hosted. Claude Code, Codex and the Antigravity CLI run on your own server or computer; the web app reaches them through a relay that you host yourself. You can read sessions, send messages, approve permissions and pick up where you left off, on a computer or a phone. Sessions are end-to-end encrypted: the relay only passes them on.

It is based on the open-source project [Happier](https://github.com/happier-dev/happier), without the hosted service, usage statistics, feedback channels and the agents that are not needed here. This is a personal project, maintained for its owner's needs. The app speaks English and Chinese.

## Install

You need Linux (x64, glibc) or macOS, and tmux (`sudo apt install tmux` on Debian and Ubuntu, `brew install tmux` on macOS; on an Intel Mac it compiles for a long time, and `sudo port install tmux` from [MacPorts](https://www.macports.org) is faster).

1. Install the command line tool. It lives in `~/.piggercode` only and needs no root:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/Piiiiiger/piggercode/pigger/install.sh | sh
   ```

2. Open a new terminal, run `piggercode setup` and choose "On this computer". It installs the relay and the background service and then prints a link: open it in a browser, create your account and approve this computer. If no agent is installed yet, it asks which one to install.
3. Add an account under Settings → Accounts & usage: a Claude or Codex subscription, an API key, or another provider's Anthropic-compatible API. Then go back to the start page and create a session. "Auto assign" uses subscription accounts. If you have none, the web app uses your API key account instead, billed by use, and says so above the input box. Sessions started in a terminal and background tasks use a key account only if you made it the agent's default on the same page.

On a server without a browser, first run `ssh -L 3005:127.0.0.1:3005 user@server` on your own computer, then open the link.

To use it from a phone or another computer, the relay needs an HTTPS address, because browsers only allow encryption on HTTPS pages. The [deployment guide](docs/deployment.md) covers the reverse proxy, several computers, updates, backups and removal.

## Security

- Whoever can sign in to your account can run commands on the computers you connected. Use a long password and sign out on devices you no longer use.
- A new relay takes its first account and then closes sign-up. Create your own account before you put the relay on the internet.
- The relay serves the web app, so run it on a machine you trust.

## Features

- **Folder view**: the sidebar lists sessions by the folders of the server, like the explorer in VS Code. Three groups come first: needs attention, running and idle.
- **Trash**: deleted sessions stay in the trash for 7 days; sessions nobody used for 7 days move there on their own. You can select many sessions and delete them at once.
- **Files**: browse, preview, download, rename and delete the files on the server.
- **Project map**: one mind map per project, which says what parts it has, what each is for and where the code is. An agent writes it and keeps it up to date.
- **Themes**: five built-in looks, each light and dark; make your own or import a VS Code theme.
- **Claude Code, Codex and Antigravity**: every session is the agent's own terminal. Antigravity (`agy`) can be used with a Google AI Pro account; with several Google accounts on a Linux server, a session moves on to the next account when one is used up.
- **User name and password**: set them once on a signed-in device, then sign in from any browser. The password never reaches the relay.
- **Command line**: `piggercode claude`, `piggercode codex` and `piggercode agy` open the same sessions as the web app. Ctrl-B, then D leaves a session running; `piggercode resume` lists them all.
- **Sessions you already have**: open the Claude Code and Codex conversations that are on the server and go on in their own terminal.
- **Shared folder**: attachments keep their file names and go to one folder on the server; mount it on your computer with SSHFS.
- **Desktop app**: installers for macOS, Windows and Linux are in Releases. On macOS and Linux the app can connect the computer it runs on: it then shares folders and runs remote commands for the server. The Windows app only shows and controls sessions.
- **Remote commands**: once you turn them on for a computer, agents on your other computers can run shell commands there. They are off by default.
- **Nothing phones home**: no usage statistics or crash reports, and nothing is downloaded from the original project.

## Layout

| Folder | What it is |
| --- | --- |
| `apps/ui` | the web app (Expo / React Native Web), also the code of the phone and desktop apps |
| `apps/cli` | the command line tool and the background service that starts and holds the sessions |
| `apps/server` | the relay |
| `apps/stack/bin` | `hstack-exec`, a small script that runs tests and checks |
| `packages/*` | shared protocol, transfer and tool code |

## Development

You need Node 22 (22.15 or newer) or 24 and later, and Yarn 1.22. Run these in the root of the repository:

```bash
yarn install --frozen-lockfile

# web app, written to apps/ui/dist
(cd apps/ui && APP_ENV=production PIGGERCODE_EMBEDDED_POLICY_ENV=production EXPO_UNSTABLE_WEB_MODAL=1 \
  yarn -s expo export --platform web --output-dir dist)

# command line tool
yarn workspace @piggercode/transfers build
yarn workspace @piggercode/cli build

# types and tests
yarn typecheck
yarn test
yarn test:integration
```

Start with [docs/README.md](docs/README.md). [docs/testing.md](docs/testing.md) explains the kinds of tests, [docs/binary-runtime.md](docs/binary-runtime.md#releases-in-this-fork) how packages are built and released.

## License

MIT, see [LICENCE](LICENCE). PiggerCode is based on Happier and keeps its copyright notice. Claude, Codex, Antigravity and other names and logos belong to their owners; PiggerCode is not affiliated with them.
