# Shared work in your own OpenUI

The installed desktop can connect to another OpenUI account service. It uses
its own UI files with the same shared chat, items and permissions. No remote
page is loaded into the privileged Electron window.

Example: Ash shares a chat. Mahit opens it in his desktop, signs in as Mahit,
and prompts that same conversation. His own cards and appearance stay intact.
The agent continues running on its original computer.

## Connection and privacy

- `openui://open?origin=…&item=…` opens a shared item. The preview build owns
  `openui-multiplayer`, so it cannot take over the installed OpenUI scheme.
  Links carry only an origin and optional resource ID, never a login or path.
- `DesktopConnections` saves one login per origin in a private local file.
  Only HTTPS is accepted except for loopback development. Redirects are refused.
- The local server forwards only `/api/multiplayer/*` and its chat/update
  WebSockets. A local Share action is handled by the local publisher; its path
  never enters a remote account request. Native-session publishing cannot be
  redirected to another computer by switching connections.
- Incoming browser cookies and agent bearer keys are never forwarded to a
  remote origin. Remote Set-Cookie headers stay in the server-side cookie jar.
  The renderer's connection snapshot contains origins and IDs only.
- Server-side account permissions still decide what can be read or prompted.
  Switching connections closes old streams and clears shared cards and chat
  state. Local cards and their positions remain unchanged.
- A late login response cannot replace a newer login or restore a forgotten
  connection. Restart restores the selected origin and its private login.
- **Keep in sync** may approve a file pairing using the current signed-in
  account. The file helper receives its own scoped key, never the chat cookie.
- **Forget this sign-in** forgets the UI cookie only. File connections are
  separate and can be removed in **People → My computers**. Revocation cannot
  erase a copy already received.

Normal sign-ins live in `~/.openui-connections`; preview sign-ins use
`~/.openui-connections-multiplayer-preview`. `OPENUI_CONNECTIONS_DIR` overrides
that location for tests. Neither profile shares native canvas data with the
other application.

## Checks

`test-desktop-connections.mjs` exercises two real account services, private
visibility, saved logins, origin separation, preferences, logout, late responses
and strict app links. `test-desktop-connection-server.mjs` runs the local proxy
and real WebSockets, prompts a simulated agent, restarts the local server,
switches accounts and revokes access. Both run in `npm run test:multiplayer`.

The client test opens the actual SessionChat inside the installed canvas and
checks that local cards and appearance survive a connection change. Shared item
tests check continuing sync, reconnect/conflict labels and account filtering.

A separate packaged macOS test used fake Ash/Mahit accounts: native login,
chat composer and streamed reply, a browser app link that retained Mahit's login,
and a local file edit synced back without a second browser approval. It used
one physical Mac and a simulated agent, with no paid model run. This is not
verification on Mahit's laptop or over a WAN.

## Remaining limits

Codex chats can now keep their native history when they move to a protected
runner in a chosen local project. Original Claude handoff is still unsupported.
Members can now publish new local files and folders through their desktop;
see [shared items](shared-items.md). A changed temporary tunnel origin needs a new
connection. A [fixed remote link](fixed-remote-link.md) keeps the same address and
login across connector and app restarts.
Server administrators can inspect gateway data; the gateway is not end-to-end
encrypted. Fully independent installed UI builds can consume the same API;
an in-app system for distributing personal UI extensions is still separate work.

Probe context: the team's device-connection source described presence tracking,
not a reusable desktop login flow. The current Entangle lookup found Mahit's
selection-mode work and unrelated notes changes, not a sync implementation.
