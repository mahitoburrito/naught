# Multiplayer in OpenUI

Multiplayer cards live on the existing desktop canvas. **People and shared
sessions** in the header opens account setup, teammates, private sessions,
sharing, personal settings, and agent permissions. Local cards stay local.
The browser at `/multiplayer` uses the same card component and canvas controls.

This build starts from the current desktop branch (`d91a862`) plus all eight
working-tree edits in `chat-desktop-light`. The focus view, session list, stylesheet, native card component and Electron
window retain the existing edits. The chat adds one small Share button.
The desktop integration adds a People button, separate Mine and Shared views,
and account dialogs. Shared sessions render the same SessionChat component.

Example: Ash opens a Claude session for Mahit. Mahit owns it. Ash cannot see it
until Mahit shares it back.

## Mine and Shared

New sessions stay in **Mine**, private to their owner. **Shared** opens a full
canvas containing only explicitly shared sessions. Private cards are hidden in
Shared, and shared cards are hidden in Mine. Each view remembers its pan and zoom
while the app is open. Switching views closes the previous chat pane.
There is no shared-area box. Sharing notices use neutral colors and disappear
after a few seconds. Existing local cards keep their saved positions and styling.
Moving a card never changes access. Removing the last share returns it to Mine.

Use the small **Share** button inside your chat, pick a person, and press Share.
They open the exact same conversation, with the same agent and messages.
Everyone who can see the session can prompt it; there is no separate view-only
mode. Sharing does not start a new agent or copy a task note to another session.
Online users get an OpenUI alert on the next refresh (within about 2.5 seconds).
Offline users see the saved alert when they next sign in. Revoking access removes
both the card and its inbox entries. No email or Slack message is sent.

The inbox is a compact **Shared with you** list: title, sender and an optional
note. Click one row to open the chat. The inbox and shared chat use the system
font; each person's text-size setting also applies to their shared chat.

Example: “send this to Mahit” puts the chosen session in Shared and adds “Ash
sent you a session” to Mahit's inbox. His other private cards stay hidden.

## Run from source

```sh
npm run build
npm run multiplayer:image
npm run multiplayer
```

Docker Desktop is needed for new isolated workspaces. Sharing an existing local
chat does not need Docker. The account service binds to loopback port 6978.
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
beside a live OpenUI without interrupting its terminals. Its preview accounts
live in `~/.openui-multiplayer-preview`; desktop sign-ins and file-sync state also
use separate preview directories. The normal build keeps `~/.openui-multiplayer`, its existing entry
point, local canvas and storage.

## Your own desktop, the same shared work

Open a shared chat in the browser, then use its small **Open in my desktop**
button. The installed OpenUI opens that item and asks for your login once.
Later links keep using your own login. The same chat updates live and everyone
with access can prompt it. Your installed UI, local cards and appearance stay
yours; the other computer supplies account data, not desktop UI code.

Example: Ash sends a chat. Mahit's desktop opens it as Mahit, even when the
link came from Ash's signed-in browser. The agent still runs on Ash's computer.

For selected files and folders, **Keep in sync** saves a fresh local copy.
The signed-in desktop approves its file connection automatically; otherwise
the browser asks once. Saved edits keep traveling both ways. The file pane
shows connection or conflict state, and the same control becomes **Open local
copy**. A download remains a separate copy.

Sharing works back the same way: Mahit can use Share on a local file or folder
while connected to the account service. His original path stays on his machine;
Ash receives that named item and its later saved edits. `openui_share` uses the
same local publisher with the agent's own Share permission.

People has a collapsed connection picker. Choose **This computer** to return
to local accounts. **Forget this sign-in** removes the saved desktop login;
file sync uses a separate device key and keeps running. **People → My computers
→ Disconnect** stops future file sync without deleting received copies.

Saved sign-ins require the same HTTPS address after reconnect or restart.
Changing a temporary tunnel address requires connecting the new address.
Only the multiplayer API crosses this connection. Native terminals, arbitrary
local file routes and source-path publishing remain on their own host.
See [desktop connections](desktop-connections.md) for boundaries and checks.

## Privacy and control

- Sessions are private by default. The account service never lists another
  person's private sessions, even to the workspace host account.
- The session owner shares with named members. Everyone shared in can read and
  prompt. Revocation closes live sockets; it cannot erase what they already saw.
- Chat submissions are serialized so two people cannot mix their messages. The
  shared chat channel does not accept raw terminal keys or host startup approvals.
- Each newly created isolated session has separate Docker volumes for its home and workspace. No host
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

Existing local chats stay on their original host. The gateway forwards only that
shared conversation, scoped image attachments and chat prompts. It never proxies
arbitrary host files, raw local terminals or unrelated sessions. Only the host's
local account can publish a local session. Removing a local share does not delete
or stop its original agent.

**A shared local agent retains its existing files, tools and keys.** A teammate
can ask it to read or change anything that those tools can access. This includes
account-wide tools the host has already given the agent. Gateway checks block
direct requests to other chats, but do not restrict what the shared agent can
reach through its own tools. This is a chat permission boundary, not a sandbox
around an existing agent. For a separate
filesystem boundary, create an isolated workspace. Those agents need their own
login before use; host logins are not copied.

The host administrator can inspect stored data and containers. This is not
end-to-end encryption or privacy from that administrator.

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
| `openui_send_session` | Share the same chat with a named person and notify their inbox |
| `openui_inbox` | Your session alerts, filtered by current access |
| `session_list` | Visible sessions only |
| `member_list` | Member IDs and usernames |
| `session_create` | Private session for yourself or a teammate |
| `session_share` / `session_revoke` | Owner-chosen access |
| `session_rename` / `session_pause` | Title, pause and resume |
| `session_input` | Prompt a visible shared chat |
| `session_delete` | Explicitly confirmed deletion |
| `preferences_get` / `preferences_set` | Your own settings |
| `canvas_layout` | Your own card positions |

The MCP initialization instructions map “send this to Mahit” to OpenUI sharing,
not another messaging app. Local agents inherit `OPENUI_SESSION_ID` from OpenUI;
`openui_context` reads that binding, and `openui_send_session` uses it when the ID
is omitted. If there is no binding, the agent must ask which session to send.
An explicit isolated session ID must come from `session_list` and belong to you.
Only the Send switch is required to share an existing chat. Retrying reuses the
same session grant and unread alert. Keep account tools on each person's
own computer: agents inside shared sandboxes do not receive account-wide keys.

Example local-agent call after the user asks to send the task:

```json
{"with":"mahit"}
```

Use `openui_send_session` with those arguments. Mahit sees the same chat and can
reply immediately.

## Verification

```sh
npm run test:multiplayer
npm run test:multiplayer:sandbox
npm run test:multiplayer:live # opt-in, real Codex replies with the existing CLI login
npm run test:multiplayer:tunnel # opt-in, disposable public HTTPS check
npx tsc --noEmit -p client/tsconfig.json
```

The API tests cover accounts, private visibility in both directions, creation for
a teammate, saved settings/layouts, invite replay, live sharing/revocation,
same-conversation prompts, no raw local terminal access, logout, hashed secrets, agent scope checks, the real
CLI, and blocked host file routes. The Docker test checks real file and network
isolation, dropped privileges, agent binaries, provider reachability and PTY use.
The tunnel check tests HTTPS cookies, login, blocked host file routes, WebSocket
traffic, and closing the link using a disposable gateway with no real files.

Privacy regressions also cover revocation during queued prompts and slow reads,
logout during image loading, revoked automation keys, disabled accounts and
WebSocket disconnects. Codex startup checks cover the current composer without
the old permissions banner, while keeping trust and login screens host-only.
Transcript discovery resolves directory aliases so `/var` and `/private/var`
on macOS find the same Codex conversation.

The [live test report](multiplayer-live-test.md) records the real two-person
Codex run, restart and access removal checks.
