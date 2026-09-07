# Multiplayer in OpenUI

Multiplayer cards live on the existing desktop canvas. **People and shared
sessions** in the header opens account setup, teammates, private sessions,
sharing, personal settings, and agent permissions. Local cards stay local.
The browser at `/multiplayer` uses the same card component and canvas controls.

This build starts from the current desktop branch (`d91a862`) plus all eight
working-tree edits in `chat-desktop-light`. The chat, focus view, session list,
stylesheet, native card component and Electron window are preserved exactly.
The desktop integration adds a People button, a Shared area and its session cards,
and the multiplayer panel; it does not replace those existing UI files.

Example: Ash opens a Claude session for Mahit. Mahit owns it. Ash cannot see it
until Mahit shares it back.

## My canvas and Shared

New sessions stay on **My canvas**, private to their owner. **Shared** moves the
view to a separate outlined area on the same canvas. Only explicitly shared
sessions go there; each person still sees only sessions they can access. Moving
a card never changes its access. Removing the last share returns it to private.
Existing local cards keep their positions and current desktop styling.

**Send / Share → Send to shared workspace** shares that one session and adds an
OpenUI inbox alert for the chosen person. It starts with watch access; control is
an explicit choice. Online users get a toast on the next refresh (within about
2.5 seconds). Offline users see the saved alert when they next sign in. Opening
an alert goes to that card and marks it read. Revoking access removes both the
card and its inbox entries. No email or Slack message is sent.

Example: “send this to Mahit” puts the chosen session in Shared and adds “Ash
sent you a session” to Mahit's inbox. His other private cards stay hidden.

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
shared directly. The send tool can instead create a fresh isolated handoff with
only an explicit task note. It does not copy the local transcript, files,
credentials, or personal instructions. The note appears in the session pane and
in `HANDOFF.md` for the new agent. Log in to the agent inside its sandbox.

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
| `openui_context` | Current OpenUI session identity; no guessing |
| `openui_send_session` | Send one session or a local task note to a named person, Shared, and their inbox |
| `openui_inbox` | Your session alerts, filtered by current access |
| `session_list` | Visible sessions only |
| `member_list` | Member IDs and usernames |
| `session_create` | Private session for yourself or a teammate |
| `session_share` / `session_revoke` | Owner-chosen access |
| `session_rename` / `session_pause` | Title, pause and resume |
| `session_input` | Input when no person holds control |
| `session_delete` | Explicitly confirmed deletion |
| `preferences_get` / `preferences_set` | Your own settings |
| `canvas_layout` | Your own card positions |

The MCP initialization instructions map “send this to Mahit” to OpenUI sharing,
not another messaging app. Local agents inherit `OPENUI_SESSION_ID` from OpenUI;
`openui_context` reads that binding, and `openui_send_session` uses it when the ID
is omitted. If there is no binding, the agent must ask which session to send.
An explicit isolated session ID must come from `session_list` and belong to you.
The Send switch is required; local handoffs also require Open. Retrying the same
handoff reuses its sandbox and unread alert. Keep account tools on each person's
own computer: agents inside shared sandboxes do not receive account-wide keys.

Example local-agent call after the user asks to send the task:

```json
{"with":"mahit","name":"Fix login","message":"The login button needs a loading state."}
```

Use `openui_send_session` with those arguments. Add `"permission":"control"`
only when the user asks to let Mahit work in the shared terminal.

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
