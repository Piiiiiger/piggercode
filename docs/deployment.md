# Deployment

How to run PiggerCode on your own machines, and the settings of its relay.

## What runs where

| Part | Runs on | What it does |
| --- | --- | --- |
| Relay (`piggercode relay host`) | one machine, usually a server | Serves the web pages, keeps the accounts and the encrypted session data, and passes messages between browsers and computers. Listens on `127.0.0.1:3005`. |
| Background service (`piggercode service`) | every connected computer | Connects that computer to the relay, starts the agents and keeps their sessions running. Takes no connections from other machines. |
| Claude Code, Codex, Antigravity | every connected computer | Every session is the agent's own terminal, kept in tmux. |

There are packages for Linux (x64, glibc) and macOS. Everything is installed for one user below `~/.piggercode`; nothing needs root.

The install script compares its download with the checksum list of the release on GitHub. What PiggerCode downloads by itself afterwards (updates, the relay, the command line that the desktop app installs) must also carry the release's signature.

## Installation

### On one computer

The three steps in the [README](../README.md) install the relay, the background service and an agent on the same computer. The app then runs at `http://127.0.0.1:3005`. To open it on another computer, start a tunnel there and use the same address:

```bash
ssh -L 3005:127.0.0.1:3005 user@server
```

### With an address for phones and other computers

The app encrypts in the browser, and browsers allow that only on `https://` pages and on `localhost`. A relay at `http://192.168.…` therefore shows an error page: it needs an HTTPS address.

1. Install the command line on the relay's machine (README, step 1), then the relay. So far only that machine can reach it:

   ```bash
   piggercode relay host install --yes \
     --env PIGGERCODE_PUBLIC_SERVER_URL=https://relay.example.com \
     --env PIGGERCODE_SERVER_TRUST_PROXY=127.0.0.1
   ```

   The first setting is the address the relay will have. The second names the reverse proxy of step 3: without it the relay sees every visitor under the proxy's address, and one of them can use up the sign-in attempts of all.

2. Create your account while nobody else can reach the relay, because the first account closes sign-up, whoever makes it. Start the tunnel from above on your own computer, open `http://127.0.0.1:3005`, create the account, and set a username and password under Settings → Account.
3. Put a reverse proxy with a certificate in front of the relay. With [Caddy](https://caddyserver.com) this is the whole configuration:

   ```
   relay.example.com {
       reverse_proxy 127.0.0.1:3005
   }
   ```

   nginx has to be told about WebSockets, and to accept what the relay accepts (100 MB):

   ```nginx
   location / {
       proxy_pass http://127.0.0.1:3005;
       proxy_http_version 1.1;
       proxy_set_header Host $host;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_read_timeout 1h;
       client_max_body_size 100m;
   }
   ```

4. Open `https://relay.example.com` and sign in with the username and password.
5. On every computer that is to run agents, the relay's own included, install the command line and tmux, then:

   ```bash
   piggercode setup --relay https://relay.example.com
   ```

If you followed the README on the relay's machine before, your account exists already: step 2 is then only the username and password.

The desktop and Android apps from this repository's Releases ask for the same address when they are first opened.

If all your devices are in one Tailscale network, you need no reverse proxy: `piggercode relay host install`, run in a terminal without `--yes`, offers `tailscale serve`, which gives the relay an HTTPS address in that network.

## Accounts

- **Sign-up** is open until the relay has its first account and closed from then on. To let others in, set `AUTH_ANONYMOUS_SIGNUP_ENABLED=true`; `false` closes it from the start. Sign-up [through GitHub](#sign-in-with-github) has settings of its own. An account sees only its own sessions and those shared with it.
- **Signing in elsewhere:** set a username and password under Settings → Account. For a phone, Settings → Add your phone shows a QR code to scan.
- **Losing access:** the relay cannot read your data and cannot reset your password. Without a signed-in device and without the password the account is lost, and so is what it stored on the relay. The agents' own conversation files on your computers stay. Open sign-up once, create a new account, and set the variable back to `false`.
- Whoever can sign in to your account can run commands on every computer connected to it.
- **The agents' own accounts:** Claude and Codex accounts are added in the app, under Settings → Accounts & usage, and work on every connected computer. “Auto assign” takes only subscription accounts. If you have none, a new session in the app uses your API key account instead (billed by use; the app says so above the input). Sessions started in a terminal and background tasks do that only if the key account is the agent's default there. A Gemini account belongs to one computer: `agy` asks for the sign-in in its first session there. On Linux, several can be added in the app, if [the computer allows it](#settings-of-a-computer).

## After you log out

On Linux, a user's services normally end with the user's last session. The installation therefore turns on lingering (`loginctl enable-linger`) and says so. If the system refuses, run the command it prints as root. On macOS the services run while the user is logged in.

## Updating, backup, removal

```bash
piggercode self update              # the command line and the background service of this computer
piggercode relay host install       # the relay; keeps its data and settings
```

Updating the relay does not change which address its own computer uses. To connect that computer to the relay without the reverse proxy, add `--use`. If the new version does not start, the installation puts the previous one back with the settings it ran with; what you changed in `server.env` stays there for the next installation.

Back up before updating the relay. Stop it first, because the database is written to while it runs:

```bash
piggercode relay host stop
(umask 077; tar czf relay-backup.tar.gz -C ~/.piggercode/self-host data config)
piggercode relay host start
```

`data` holds the database, uploaded files and `handy-master-secret.txt`, the key the relay signs sign-ins with; keep the three together, and the archive private.

To restore, stop the relay if one runs there, move its `data` and `config` away, unpack the archive in their place and install:

```bash
mkdir -p ~/.piggercode/self-host
tar xzf relay-backup.tar.gz -C ~/.piggercode/self-host
piggercode relay host install
```

The installation keeps the restored settings and hands them to the service. If your home folder has another path than before, first delete the line `DATABASE_URL` from `config/server.env`; the installation writes it anew.

To remove PiggerCode from a computer:

```bash
piggercode service uninstall
piggercode doctor clean             # ends the sessions that still run here; their agents would write into the folder again
piggercode relay host uninstall     # where the relay ran; its data stays in ~/.piggercode/self-host/data
rm -rf ~/.piggercode                # everything else, the relay's data included
```

Delete the line with `.piggercode/bin` from `~/.bashrc` and `~/.profile` (or `~/.bash_profile`), with zsh from `~/.zshrc` and `~/.zprofile`. On Linux `systemctl --user revert piggercode-daemon.default` deletes settings you gave the service, and `loginctl disable-linger` ends lingering, if no other service of yours needs it. PiggerCode's programs are built with Bun, which keeps a cache in `~/.bun`; delete that folder if you do not use Bun yourself.

## Settings of the relay

Set them with `piggercode relay host install --env NAME=value` (repeat `--env` for more). They are written to `~/.piggercode/self-host/config/server.env` and kept by later updates. The service has its own copy, so after changing the file by hand run `piggercode relay host install` again.

Write secrets, such as `GITHUB_CLIENT_SECRET`, into the file: what you pass with `--env` stays in your shell's history, and other users of the computer can see it while the command runs. The folders `config` and `data` and the service's copy can be read only by the user the relay runs as. The exception is macOS with `--mode system`, where every user of the Mac can look up the settings of the service; on a shared Mac leave `--mode` out.

| Variable | Meaning |
| --- | --- |
| `AUTH_ANONYMOUS_SIGNUP_ENABLED` | Accounts created without a provider such as GitHub. `true`: anyone who reaches the relay can create one. `false`: nobody. Unset: only until the relay has its first account. |
| `PIGGERCODE_SERVER_TRUST_PROXY` | Addresses or networks of your reverse proxies, comma-separated. |
| `PORT` | The relay's port, `3005` by default. |
| `PIGGERCODE_SERVER_HOST` | The address it listens on, `127.0.0.1` by default. `0.0.0.0` lets other machines reach it without the reverse proxy, unencrypted. |
| `PIGGERCODE_PUBLIC_SERVER_URL` | The address other devices reach the relay at. The app puts it into its QR codes, and the browser returns to it after a sign-in with GitHub. |
| `PIGGERCODE_WEBAPP_URL` | The address of the web pages, needed only when the relay does not serve them itself. The browser then returns there; it must be `https`, or `http` on this machine. Without either address it is sent to `http://localhost:<PORT>`. |
| `METRICS_ENABLED`, `METRICS_PORT` | `true` opens a second port (`9090`) with Prometheus figures, `/health` and `/ready`. It is off by default and listens on every interface. An update turns it off again unless the variable is given once more. |
| `PIGGERCODE_SERVER_LOG_FORMAT` | `json` writes structured logs. |
| `PIGGERCODE_SERVER_LOG_LEVEL` | `info` by default: of the requests, only those that end with an error are logged. `debug` logs every request, some 25 MB a day for one person. |

`piggercode relay host status` shows whether the relay runs, and its logs are in `~/.piggercode/self-host/logs`. `--mode system`, as root, installs the relay for the whole machine instead of one user, with its files outside the home folder.

### Sign-in with GitHub

Optional. Linking a GitHub identity needs an OAuth app, and `PIGGERCODE_PUBLIC_SERVER_URL` to return to:

- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
- `GITHUB_REDIRECT_URL`: `https://relay.example.com/v1/oauth/github/callback`
- `GITHUB_STORE_ACCESS_TOKEN`: `true` keeps the users' tokens, encrypted (default `false`)

Restricting the relay to GitHub users:

- `AUTH_ANONYMOUS_SIGNUP_ENABLED`: `false`. Unset, the first account could still be created without GitHub
- `AUTH_SIGNUP_PROVIDERS`, `AUTH_REQUIRED_LOGIN_PROVIDERS`: `github`
- `AUTH_GITHUB_ALLOWED_USERS`, `AUTH_GITHUB_ALLOWED_ORGS`: comma-separated, lowercase. Without either of them everyone with a GitHub account can sign up; with both, both have to match. `AUTH_GITHUB_ORG_MATCH` is `any` (default) or `all`
- `AUTH_OFFBOARDING_ENABLED` (default `true` with an organisation allowlist): the relay asks GitHub again whether someone still belongs to the organisation, every `AUTH_OFFBOARDING_INTERVAL_SECONDS` (default `86400`, one day; at least `60`)
- `AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE`: `github_app` (recommended with an organisation allowlist) or `oauth_user_token`
- for `github_app`: `AUTH_GITHUB_APP_ID`, `AUTH_GITHUB_APP_PRIVATE_KEY` (PEM), `AUTH_GITHUB_APP_INSTALLATION_ID_BY_ORG` (`acme=123,other=456`)

## Settings of a computer

`piggercode status` says whether this computer's background service is connected to the relay and, if not, why.

The service does not read your shell's profile. On Linux, `systemctl --user edit piggercode-daemon.default` adds variables to it:

```ini
[Service]
Environment=HTTPS_PROXY=http://127.0.0.1:8080
```

- `piggercode service restart` makes it use them; open sessions go on.
- `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` reach the agents too.
- `PIGGERCODE_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED=1` lets computers of one account send each other files directly when a session moves between them. It opens a port on this computer; without it the relay passes the files on.

Two features need programs of the system:

- **Sharing a folder** with another computer: OpenSSH and, on Linux, `bubblewrap` on the computer that shares it; `sshfs` and an SSH address that the first one reaches (`piggercode machine shared-folders address <host[:port]>`) on the computer that uses it.
- **Gemini accounts added in the app**: Linux, with `unshare`, `setpriv` and `mount` (util-linux).

On Linux both also need user namespaces, and so does Codex's own sandbox. Ubuntu 24.04 and later [restrict them](https://documentation.ubuntu.com/release-notes/24.04/) for ordinary programs: adding a Gemini account then says so, and the connection of a shared folder ends with an error from `bwrap`.

- **Shared folders and Codex** need them for `bubblewrap` only. Ubuntu 25.04 and later allow it. On 24.04, load the profile that Ubuntu brings along, as [Codex's guide](https://learn.chatgpt.com/docs/sandboxing) describes:

  ```bash
  sudo apt install bubblewrap apparmor-profiles
  sudo install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/bwrap-userns-restrict
  sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
  ```

- **Gemini accounts added in the app** need the restriction off as a whole. Put `kernel.apparmor_restrict_unprivileged_userns=0` into `/etc/sysctl.d/60-apparmor-namespace.conf` and restart the computer. This turns the protection off for every program there. A computer where it has been on from the start can also do without: sign in to `agy` in a terminal and use that one Gemini account.

## Other databases and several relay processes

The published relay keeps its data in SQLite, which is enough for one process and the people around one relay. For Postgres, MySQL, S3 or several processes, build the relay yourself:

```bash
yarn install --frozen-lockfile
PIGGERCODE_BUILD_DB_PROVIDERS=all PIGGERCODE_EMBEDDED_POLICY_ENV=production \
  node scripts/pipeline/release/build-server-binaries.mjs --version 0.0.1 --targets linux-x64
```

Unpack the archive from `dist/release-assets/server` and pass its program to `piggercode relay host install --server-binary <folder>/happier-server --env …`. If you run it under your own service manager instead, name what the installer would:

- `PIGGERCODE_SERVER_UI_DIR=<folder>/ui-web/current`: the web pages.
- `PIGGERCODE_SERVER_LIGHT_DATA_DIR`: the folder for uploaded files and, with SQLite, the database. `~/.piggercode/server-light` by default.
- `HANDY_MASTER_SECRET`: a long random value, the same for all processes of the relay.

Then, whichever way it runs:

- **Postgres or MySQL (8.0.16 or newer):** `PIGGERCODE_DB_PROVIDER=postgres` or `mysql`, and `DATABASE_URL`.
- **S3:** `PIGGERCODE_FILES_BACKEND=s3`, `S3_HOST`, `S3_PORT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_PUBLIC_URL`, `S3_USE_SSL` (default `true`).
- **Redis:** only for several processes: `REDIS_URL` and `PIGGERCODE_SOCKET_ADAPTER=redis-streams`, and a load balancer that keeps a client on one process. `yarn --cwd apps/server validate:redis-adapter` checks the setup from a source checkout.
- **Migrations** run at the start. With several processes, let one step run `happier-server-migrate` first and start the others with `RUN_MIGRATIONS=0`.
- A worker-only process has no port except the metrics port, so its probes need `METRICS_ENABLED=true`.

Up to version 0.3.94 a relay started without a data folder kept its data in `~/.happy/server-light`, or without a home folder in `happier-server-light` in the temporary folder. The original project uses the same places. Before you start a newer version, make sure that the folder is PiggerCode's, back up the database (and `handy-master-secret.txt`, if you did not set `HANDY_MASTER_SECRET`), and name the folder in `PIGGERCODE_SERVER_LIGHT_DATA_DIR`. Without it the relay starts empty, or with your database but another key, and every sign-in ends.

## Running from source

`yarn workspace @piggercode/server dev:light` starts a relay with a local database. For the full set-up, `yarn workspace @piggercode/server db`, `redis` and `s3` (then `s3:init`) start the services in Docker, and `dev` starts the relay with the settings from `.env` and `.env.dev`.
