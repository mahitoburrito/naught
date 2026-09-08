# Native file sync

Status: the desktop-side sync client, pairing API, browser approval and checked
copy engine are implemented. Two actual local engines pass the integration test.
This is not yet the one-click desktop flow: automatic engine provisioning,
the item’s “Keep here” action and native connection management remain to wire.
Nothing starts a file engine merely by opening the current OpenUI.

Example: Ash publishes `plan.md`, grants Mahit access, and binds it locally.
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
These are code APIs until desktop/agent actions are wired to them.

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

Current validation: 47 client tests, 24 backend tests and the actual two-engine
integration test pass (72 total), plus both TypeScript checks and the client
production build. Supervisor tests verify parent loss and expired permission
renewals terminate the child process. Preview reads also reject named pipes
without blocking the host server.

Run the real test with `OPENUI_TEST_SYNCTHING_BINARY` pointing to a verified
engine and `node --test scripts/test-multiplayer-native-sync.mjs` after the
Electron TypeScript build. It skips explicitly if the binary is absent.
The engine is not bundled or automatically installed yet. Public discovery,
relay/NAT and two physical machines still need integration verification.

Next: verified engine packaging, one native OpenUI connection flow, the small
Keep here action, visible conflict/reconnect state, persistent publisher binding,
and recipient publishing. Session/agent checkpoint handoff, enforced tool/file
isolation and independently editable UI packages remain separate unfinished
parts of the larger multiplayer goal.

Probe context: the team’s [device-auth tests](https://github.com/prbe-ai/research-os/blob/c6ac6ed0fe27c16cc15270f64199dccf982dfdfd/tests/integration/test_device_auth_grants.py)
provided the one-approval/verifier/retry pattern. The shared-file searches found
upload APIs, not a reusable local sync boundary. Syncthing’s [configuration API](https://docs.syncthing.net/rest/config.html)
and [ignore-file rules](https://docs.syncthing.net/users/ignoring.html) guided the
adapter; its [device ID format](https://docs.syncthing.net/dev/device-ids.html)
defines the transport identity check.
