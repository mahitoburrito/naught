# Native file sync

Status: Share prepares the source. **Keep in sync** creates a local copy. A
signed-in remote desktop approves that account's connection automatically;
otherwise the browser asks once. Later saved edits sync both ways, including after
OpenUI restarts. The native app installs a checked, pinned helper as needed.
Sessions still run on their original host; this moves selected files only.

Example: Ash shares `plan.md` with Mahit.
Mahit keeps that item in a fresh folder once. Later saved edits travel both ways.
Sharing the file never expands to its siblings. A folder share includes later
regular files inside the chosen folder and the same exclusions as live previews.

## What runs

`SharedSyncClient` keeps one private connection and local bindings on each
computer. It starts a dedicated `SyncthingRuntime`, never the person’s existing
Syncthing profile. The native engine syncs separate staging folders.
`SharedFileBridge` checks data between staging and the chosen working folder.
Local paths stay on their own computer. The gateway returns named item IDs,
labels and permitted transport peers, never source paths or engine API keys.

The helper asks for a short-lived pairing request with a SHA-256 verifier
challenge. Its URL opens the existing OpenUI login and one Connect dialog.
Only the requesting desktop can exchange the approved request. Retrying a lost
exchange returns the same credential; a revoked credential cannot be reminted
through that request. The private key lasts 90 days and is revocable.

Device credentials can join/leave visible item memberships and read their own
sync plan. They cannot read other API routes, prompt agents, pair more computers,
edit account settings or issue agent tokens. Browser approval and credential
storage are separate from agent automation. Transport IDs are persistent
certificate identities, checked for valid format and unique across accounts.

Every recipient connects only to publishing account devices. Recipients do not
form a full mesh with one another. Current grants, disabled users, removed items,
device expiration and device removal all filter the next plan. Helpers poll
every 1.5 seconds, remove stale transport grants first, then reconcile copies.
Loss of the permission service stops the engine. A separate supervisor stops it
if OpenUI crashes or permission renewals cease for ten seconds. Revocation is
bounded by that refresh/shutdown window, not an instantaneous network recall.
Previously received content remains on the recipient’s disk.

## File boundaries and recovery

- A new received item gets a new dedicated local folder. An existing directory
  is never silently adopted. Binding an existing project is explicit.
- Only regular files are copied; symlinks, hard links, devices and secret-path
  exclusions are blocked. No project hooks or executable code run during sync.
- Reads check paths and have a 32 MB bound. Each scan has a 5,000-entry,
  32-level and 256 MB limit. An incomplete scan does not become mass deletion.
- Both roots have an unsynced marker. A replaced/missing root stops copying.
- A private journal records both sides’ content hashes. Writes compare the
  current hash, save replaced content, then rename a temporary file atomically.
- If both sides changed, the bridge preserves both and reports a conflict.
  Syncthing conflict copies are also retained. There is no semantic code merge.
- New files start with private permissions; existing destination permission bits
  are retained. Executable modes, ownership and extended attributes are not
  transferred between computers.

These checks bound file copying. They are not an agent sandbox, a guarantee that
selected source text contains no secrets, or a storage quota against an abusive
authorized peer. Staging/history retention and efficient indexed scans still
need production limits. An adversarial local process racing filesystem changes
requires an OS isolation boundary; a path check is not that boundary.

## Interfaces

Browser: `POST /device-pairing`, `GET /device-pairing/:id`,
`POST /device-pairing/:id/approve`, `POST /device-pairing/:id/exchange`,
`GET /devices`, `DELETE /devices/:id` under `/api/multiplayer`.
The begin/exchange endpoints are public but origin checked and bounded;
preview/approve/revoke require a browser account, not an automation key.

Native: `GET /device-sync/plan`, `POST /device-sync/items/:id`,
`DELETE /device-sync/items/:id`. The desktop sends its saved device bearer
credential and the exact configured Origin over HTTPS (loopback HTTP for tests).
Redirects are rejected. The Syncthing REST port is loopback-only, key protected,
and never proxied through the public gateway.

`SharedSyncClient.pair(origin, name, openBrowser)` saves the local connection.
`keep(id)` creates a fresh incoming copy; `keep(id, exactLocalPath)` explicitly
binds an existing item. `start()` maintains sync; `stop()` stops it without
erasing copies. `forget(id)` removes that local subscription, leaving files.
The small **Keep in sync** link opens the desktop through `openui://keep` with only
the gateway origin and item ID. It cannot carry a destination path, password or
shell command. A preview build uses its own `openui-multiplayer` scheme.
Markdown opens in the existing OpenUI viewer; other items are shown in the file
manager. Downloads remain available as separate copies in the item details.

`openui_keep_local` handles "keep this here" for an agent with Manage enabled.
It checks the account and item grant before asking the local desktop to connect.
`openui_local_items` returns that account's local paths and connection states.
The desktop's `/api/file-sync` routes stay on its guarded local port; they are
never forwarded through the public gateway.

The helper is Syncthing v2.1.3. Its official release archive must match a pinned
SHA-256 before extraction. Only the executable and license are extracted; the
cached executable is checked before reuse. Nothing runs an install shell.
macOS ARM64 download, execution, cache reuse and tamper repair are tested.
Other platform archive hashes are pinned; their native execution is untested.

## Evidence and remaining work

`scripts/test-multiplayer-native-sync.mjs` uses two real Syncthing v2.1.3
processes, disposable accounts, private roots and loopback-only transport.
It verifies the original working folder receives recipient edits, later files
arrive without another Share, identity/bindings survive restart, offline edits
catch up, deletions travel, and grant/device removal ends future delivery. The
same run syncs an individually selected file without its sibling and verifies
that revoking the folder does not stop that separately shared file.
Separate tests cover proof mismatch, credential scope/retry/revocation,
unsafe paths, conflicts, backups, one-file scope and supervisor termination.
No Mahit device, live agent, paid model or real project was used.

`scripts/test-keep-here.mjs` covers automatic source publishing, one approval,
repeat Keep requests, desktop and host restarts, two-way edits and unsharing.
`scripts/test-native-sync-tools.mjs` checks agent permissions and excludes other
local accounts from returned paths. `scripts/test-syncthing-install.mjs` tests
the checked download and modified-cache repair with explicit download opt-in.
Supervisor tests verify parent loss and expired permission renewals terminate
the child process. Preview reads reject named pipes without blocking the host.

The desktop-connection phase passed 54 client tests, 28 backend/tool tests and
three real native-flow checks, with both TypeScript checks and the production build.
Member publishing adds a fourth real native-flow check; all four pass together.
The prior helper-install phase also passed its two installer checks.
An actual packaged macOS app also passed a browser Keep in sync click, OS app-link
delivery, the Connect dialog in an already-open tab, automatic helper install,
opening the local Markdown pane, two-way edits and reuse of the same approval.
Open Markdown panes also refresh saved changes without another Reload click.
That run used two engines and two fake accounts on one physical Mac.

Run the real test with `OPENUI_TEST_SYNCTHING_BINARY` pointing to a verified
engine and `node --test scripts/test-multiplayer-native-sync.mjs` after the
Electron TypeScript build. It skips explicitly if the binary is absent.
Public discovery and relays are configured. Two physical machines, WAN recovery
and a stable public gateway address still need integration verification. A
temporary tunnel address changing is not covered by the same-origin restart test.

The shared file pane shows account-scoped connection/conflict state in one line:
**Live sync · saved edits go both ways**. Its single action becomes **Open local
copy**. When all of this item's other copies are offline, it says **Waiting for
another copy · sync resumes when it connects**. Some offline copies produce a
quiet catch-up message; a temporary service failure says **Reconnecting
automatically**. Neither asks the user to share again. Only a stopped/expired
connection offers **Reconnect sync**.

The helper reads Syncthing's `system/connections` once per cycle and counts only
the current item's authorized peers. A different shared item being online cannot
make this one look connected. Counts are not delivery acknowledgements: **Live
sync** means the ongoing connection is available, not that every file has arrived.
A stopped helper immediately reports disconnected. The file pane and desktop
notice use the same labels; details explain saved edits, offline catch-up and the
chosen file/folder boundary. Chat sync and moving an agent remain separate.

The status change passed 54 client checks and all four native-sync checks, with
real engines and no skipped tests. These include an offline recipient, automatic
catch-up and a private item's status staying separate from an online shared item.
The packaged desktop also passed sharing in both directions and showed the new
label in the existing canvas. See the [desktop evidence](../../../openui-research/multiplayer-sync/ongoing-sync-desktop-evidence.json)
and [file view](../../../openui-research/multiplayer-sync/ongoing-sync-native-file.png).
This used fake accounts and a simulated chat agent on one Mac.

Members can publish their own local items through the same Share action. The
gateway keeps a separate checked copy and transport identity per publishing
account. See [sharing back](shared-items.md#sharing-back-from-another-desktop).

Next: explicit publisher reconnection after device removal/expiry.
Session/agent checkpoint handoff, enforced tool/file
isolation and a distributable personal UI extension system remain separate unfinished
parts of the larger multiplayer goal.

Probe context: the team’s [device-auth tests](https://github.com/prbe-ai/research-os/blob/c6ac6ed0fe27c16cc15270f64199dccf982dfdfd/tests/integration/test_device_auth_grants.py)
provided the one-approval/verifier/retry pattern. The shared-file searches found
upload APIs, not a reusable local sync boundary. Syncthing’s [configuration API](https://docs.syncthing.net/rest/config.html)
and [ignore-file rules](https://docs.syncthing.net/users/ignoring.html) guided the
adapter; its [device ID format](https://docs.syncthing.net/dev/device-ids.html)
defines the transport identity check.
