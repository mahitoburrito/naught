# Connect a personal computer to the same chat

Status: the signed-in desktop connector and outbound runner channel are
implemented. Real HTTP and WebSocket tests move a real native Codex session,
prompt it from both accounts, change the selected test project and reconnect
to the same native service after gateway restart. The native tests use scripted
model replies and isolated containers on one Mac, not two physical computers.

Example: Mahit's app connects to the session service. The service sends his
runner one shared chat. Both people keep using the same OpenUI chat UI.

## The connection

`DesktopRunnerConnection` listens to the existing `DesktopConnections` account
and credential changes. It uses that desktop's own saved login to register a
separate computer key. A private directory per account and origin holds the
key and local runner journal. Account switching closes the old socket;
returning to an account reuses its local adapter, including any operation that
was already finishing. Neither key nor remote cookie enters the UI snapshot.

The constructor requires a trusted local `createHost` factory. It receives the
checked account, host ID, origin and private journal directory. That factory
must create the `CodexRunnerHost` with the recipient's selected project and own
login. It must not choose a project from an incoming browser path or execute
project code during setup. The [local project backend](local-runner-projects.md)
now stores per-chat choices and mounts the chosen folder with saved edits in
both directions. This factory is not wired into Electron startup yet: the
native picker and receiver login flow still need implementation.

`POST /api/multiplayer/runner-devices` accepts an ID, display name and SHA-256
hash of a locally generated random key, using the user's ordinary cookie login.
Repeating the same registration is idempotent. Another account cannot claim
that ID, and another key cannot replace it. `GET` lists only the user's devices;
`DELETE /:id` revokes a link. Agent automation keys cannot register or revoke
devices. The gateway keeps only the key hash, in a private durable journal.
Revocation keeps an identity tombstone so old bindings cannot be reassigned.

The desktop dials `/ws/runner-device` with its separate bearer key and the exact
trusted origin. HTTPS origins use WSS; HTTP is limited by the existing local
origin policy. No incoming desktop port, SSH key, peer executor URL or extra
paid service is required. Normal browser cookies, file-sync credentials,
redirects, wrong origins, query arguments and duplicate live device sockets
are refused. Existing file-sync keys remain file-only.

The gateway registers a stable proxy for each device under its own account.
Move targets include only that caller's online computers. Every operation and
reply checks the live device key; revocation or a disabled account closes the
channel. A device key can answer its own pending runner calls. It cannot list
sessions, send a prompt into the gateway, or publish unsolicited messages.

## What crosses the link

The allowlist is checkpoint, stage, retire, restore, discard, activate, state,
messages, prompt, pause, image and upload. An explicit dispatcher checks the
method, exact argument shape, host/runner binding, move IDs, generations,
image IDs, image signatures and bounds. There is no general process or file
endpoint. The trusted gateway still sees the shared native checkpoint and
chat; this is not end-to-end encryption against the gateway owner.

Checkpoints retain the existing 32 MB native JSONL limit. This dedicated socket
allows its base64 envelope plus 128 KB overhead, without compression. Public
chat sockets keep their 128 KB limit. Images remain bounded at 20 MB; transcript
results at 8 MB. Each connection permits at most eight pending calls. This
version buffers a bounded checkpoint envelope rather than streaming chunks.

The local adapter supplies isolation; the transport is not a sandbox.
Codex runners also enforce [login and control-path read denials](native-runner-login-privacy.md).
Generation checks and durable move IDs remain enforced by `CodexRunnerHost`.
An already accepted operation may finish after the link drops. Queued calls
from an old socket cannot begin after reconnecting. The coordinator must still
receive positive stop confirmation before starting another runner.

## Reconnect and limits

Heartbeats detect dead connections. The desktop reconnects with increasing
delay while retaining its local adapter and durable identity. The gateway
reloads the same device IDs and session bindings after restart. Reconnection
alone sends no prompt, starts no agent and repeats no ambiguous request.

A lost stage reply leaves the move fenced until the target confirms discard.
A lost retirement reply leaves the move fenced until the same stop operation
is confirmed. The current caller can retry that original move UUID. A lost
prompt reply returns an error and is not automatically replayed; a durable
end-to-end user prompt receipt is still future work.

Keys currently expire after 30 days. Expired/revoked identities are not silently
replaced. Renewal and explicit removal/recovery controls still need desktop UX.
One desktop process must own a local runner journal. Simultaneous applications
sharing that directory, OS/Docker restart recovery, WAN sleep/wake behavior and
two physical machines need further work or verification.

This does not yet enable a complete **Run here** user flow. Remaining wiring:
the native folder picker, connecting kept folders to that choice, own native login, attachments
across a move, the existing chat's small control, and phone access. Legacy host
PTY agents still retain broad host tools; these new API checks do not isolate
those processes. No UI redesign is part of this transport change.

## Checks and Probe context

`npm run test:multiplayer:runner-transport` covers the real outbound socket,
large checkpoint in both directions, both accounts prompting, image upload and
download, pause, gateway restart, private account keys, revocation across
restart, duplicate/invalid handshakes, unsolicited command refusal, lost stage,
stop and prompt replies, desktop account switching and protocol validation.
`npm run test:multiplayer:native-runner` also runs the real native continuation
through this socket, with scripted model replies and cleanup of its fixtures.

Probe context: [the team's device-pairing implementation](https://github.com/prbe-ai/research-os/commit/45791c0bf01a7d40901ed39f7ceeee793c920afe)
establishes account-owned, revocable device credentials. This OpenUI connector
uses an already signed-in desktop instead of that implementation's browser
pairing JWT. [The committed writer-fencing change](https://github.com/prbe-ai/research-os/commit/95acf9b69c7df0af1ebf56d0ede65584e7e1be0a)
supports preserving operation receipts and rejecting stale generations. A
later lookup found historical OpenUI UI work and connection notification work,
not an existing implementation of this runner channel.
