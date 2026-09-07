# Multiplayer in OpenUI

Multiplayer cards live on the existing desktop canvas. **People and shared
sessions** in the header opens account setup, teammates, private sessions,
sharing, personal settings, and agent permissions. Local cards stay local.
The browser at `/multiplayer` uses the same card component and canvas controls.

This build starts from the current desktop branch (`d91a862`) plus all eight
working-tree edits in `chat-desktop-light`. The chat, focus view, session list,
stylesheet, native card component and Electron window are preserved exactly.
The desktop integration adds a People button, one canvas node type and the
multiplayer panel; it does not replace those existing UI files.

Example: Ash opens a Claude session for Mahit. Mahit owns it. Ash cannot see it
until Mahit shares it back.

## Run from source

```sh
npm run build
npm run multiplayer:image
npm run multiplayer
```

Docker Desktop must be running. The account service binds to loopback port 6978.
Opening the desktop's People button also starts it if it is not running. First
setup in the desktop uses a one-time key stored privately on the host. Choose
your own username and password; invite the second person from People.

For a remote teammate, choose **People → Open join link**, then create an invite.
This uses `cloudflared` installed on the host. The temporary address works while
OpenUI is running and changes each time it starts. **Close join link** ends it.
[Cloudflare Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)
are for trying this out; they have no uptime guarantee.

For a fixed address, put only port 6978 behind an HTTPS reverse proxy (including
WebSocket upgrades), preserve its public Host, and save that HTTPS origin in
People. Do not expose the desktop's local server port. Invite links expire after
24 hours and work once. Localhost links do not work on another laptop.

`npm run pack:multiplayer` builds a separately named **OpenUI Multiplayer** app.
It uses the existing desktop UI with fresh local canvas storage, so it can run
beside a live OpenUI without interrupting its terminals. Account/session data
still lives in `~/.openui-multiplayer`. The normal build keeps its existing entry
point, local canvas and storage.

## Privacy and control

- Sessions are private by default. The account service never lists another
  person's private sessions, even to the workspace host account.
- The session owner can grant watch or control access to named members.
  Revocation closes their live sockets; it cannot erase what they already saw.
- Only one browser connection has terminal control. Other viewers cannot type
  or resize it. An automation tool cannot interrupt a person holding control.
- Each session has separate Docker volumes for its home and workspace. No host
  folders, cloud credentials, SSH keys, Docker socket, or agent credentials are
  mounted or copied. Clone the intended repository inside the session.
- Each agent starts behind a fail-closed firewall and a per-session HTTPS proxy.
  The proxy permits named AI, authentication, GitHub, npm and Python package
  endpoints, rejects private IPs, and connects to the address it checked. All
  other outgoing traffic, including host and peer services, is blocked.
- The fixed root bootstrap drops all capabilities before starting the user's
  terminal. The root filesystem is read-only; the user cannot change its
  firewall. The host PTY runs `docker exec` directly, with no host parent shell
  to fall back into when the container exits.
- Appearance, text size, instructions and canvas positions belong to the signed
  in account. Instructions apply to new sessions. Pausing preserves files;
  deleting a session deletes its files and login.

This protects laptop files and separates app accounts. It is not end-to-end
encryption or protection against the computer administrator: whoever controls
Docker and the host can inspect its containers. A trusted HTTPS proxy can also
see the web traffic it terminates. For privacy from both laptop owners, run the
account service and containers on a separately administered host.

Watch shares screen/history, which may contain secrets. Control shares all files
and any credentials stored **inside that session**. Use a separate or scoped
agent/repository login there. Existing unrestricted local terminals cannot be
shared directly; start a private multiplayer workspace instead.

## Agent tools

In **People → Agent tools**, choose the allowed actions. Read access to your own
visible sessions is included; create, share, control, manage and settings are
separate switches. Turning access off revokes the key. Keys expire in seven days.
They cannot create invites, change the public address, remove people, or broaden
their own permissions.

The desktop saves the identity to `~/.openui-multiplayer/tool-identity.json` with
owner-only permissions. Keep it on your own computer. Never copy an account's
tool identity into a shared sandbox. A browser user can save the provided JSON
to that private file on their own laptop. Set `OPENUI_MULTIPLAYER_IDENTITY` to
use a different private identity file.

```sh
openui-control multiplayer tools
openui-control multiplayer session.list
openui-control multiplayer member.list
openui-control multiplayer session.create '{"name":"Fix login","agent":"claude","for":"mahit"}'
```

The companion stdio MCP server is `openui-multiplayer-mcp`. It exposes:

| Tool | Purpose |
| --- | --- |
| `session_list` | Visible sessions only |
| `member_list` | Member IDs and usernames |
| `session_create` | Private session for yourself or a teammate |
| `session_share` / `session_revoke` | Owner-chosen access |
| `session_rename` / `session_pause` | Title, pause and resume |
| `session_input` | Input when no person holds control |
| `session_delete` | Explicitly confirmed deletion |
| `preferences_get` / `preferences_set` | Your own settings |
| `canvas_layout` | Your own card positions |

## Verification

```sh
npm run test:multiplayer
npm run test:multiplayer:sandbox
npm run test:multiplayer:tunnel # opt-in, disposable public HTTPS check
npx tsc --noEmit -p client/tsconfig.json
```

The API tests cover accounts, private visibility in both directions, creation for
a teammate, saved settings/layouts, invite replay, live sharing/revocation,
single-controller input, logout, hashed secrets, agent scope checks, the real
CLI, and blocked host file routes. The Docker test checks real file and network
isolation, dropped privileges, agent binaries, provider reachability and PTY use.
The tunnel check tests HTTPS cookies, login, blocked host file routes, WebSocket
traffic, and closing the link using a disposable gateway with no real files.
