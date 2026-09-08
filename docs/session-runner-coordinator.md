# One chat, one current computer

Status: the coordinator and gateway routes are implemented. Tests use both
simulated adapters and a [real local Docker adapter](native-codex-runner.md),
including the [outbound device transport](paired-runner-transport.md).
The native project/login adapter is not wired into Electron by default, so this does not enable a
working **Run here** button. The existing
canvas, Share flow, file sync and personal UI are unchanged.

Example: after a move, Mahit's next prompt uses the new runner while both
people keep the same public OpenUI session ID.

## What is saved

`SessionRunnerCoordinator` owns `runner-state.json` beside the private account
store. It records the active computer, private runner ID, generation, move phase
and retry receipts. Writes use a private temporary file, file fsync, atomic
rename and directory fsync. A failed write stops further routing; an account
save cannot overwrite runner state. One gateway process must own this directory.
Cross-process writers and non-POSIX filesystem durability are not supported.

Checked native checkpoint envelopes live in a separate private directory.
Neither the public session list nor the move response returns their native
bytes, paths or private runner IDs. This is private on-disk storage, not
end-to-end encryption against the gateway owner.

## Moving and recovering

1. Save move intent and fence raw terminals. Prompts queue behind the move.
2. Freeze the source and capture its exact supported native checkpoint.
3. Stage the destination without starting any agent or startup hooks.
4. Save retirement intent, then require positive confirmation that the whole
   source runner stopped, including background commands.
5. Save the new binding and generation before activating the destination.
6. Confirm that exact generation is active, save the receipt and route prompts.

A lost reply is retried with the same UUID `requestId`. It does not create a new
move. Even an “already on this computer” result gets a durable receipt. Receipts
are retained: after 256 per session, new moves are refused instead of forgetting
old IDs and risking duplicate execution. The journal also has a 2 MB bound.

Before retirement, cancellation is saved **before** restoring the source.
The destination must first confirm it was discarded. A failed discard leaves
the source frozen. After retirement starts, failure goes forward or remains
stopped; it never silently revives the old runner. Unknown remote state remains
fenced. Reload cancels unfinished pre-retirement moves and accepts a matching
already-active receiver only while access remains valid. Other cases require
retrying the original request. A revoked receiver is stopped during recovery.

The session owner or requesting member can cancel. Each move requires current
session access and a destination registered to that member. Sign-in, membership
and cancellation are checked again around remote calls. View still includes
prompt permission. Agent keys require both `create` and `control` to request a
move; `read` can inspect authorized move status. File-sync pairing credentials
do not grant runner control.

## Gateway behavior

- `GET /api/multiplayer/sessions/:id/move`: this session's status and the caller's
  connected computers.
- `POST .../move`: `{requestId, hostId}` only; no browser-supplied host URL, path
  or remote execution proxy.
- `POST .../move/cancel`: cancel or finish stopping the saved move.

Chat prompts, uploads and management serialize with moves. Messages, images,
pause and deletion use the current registered runner. Existing terminal sockets
close when a move begins; new terminal connections and stale raw commands are
refused. Account updates include only sessions that account can see.
During a move, transcript/image reads currently return 409; retaining a visible
saved transcript while a real move runs remains UI work. Deletion of a moved
session stops its current runner and removes its share; it does not delete a
recipient's existing local files or project volumes.

## Adapter work still needed

`SessionRunnerHost` is a trusted backend interface, not a security boundary by
itself. Production adapters must enforce generations and idempotent operation
IDs locally, persist their own stop/activation facts, and never reactivate a
retired generation on a delayed request. `retire` and `discard` must confirm
whole-process/container termination. A network timeout cannot stand in for that
confirmation. They must identify the exact native root session, preserve native
history and attachments, check selected project files/conflicts, and use the
recipient's own login before activation. Stage must not execute transferred
startup hooks. Restore must be idempotent when the source is already active.

`CodexRunnerHost` now supplies the local Docker adapter and native service. The
paired-device transport and signed-in desktop connector are implemented; the
selected-project/login callback still needs wiring into Electron. The
ordinary legacy host PTY is still outside their isolation boundary. Its shared
agent tools can retain broad host access; these routing checks do not sandbox
them. Supported native-account resume, Claude, stopped-runner recovery UX,
physical two-computer tests and phone/WAN access still need implementation or
verification before exposing the full move.

## Checks and team context

`npm run test:multiplayer:runner` covers 16 checks, including the actual HTTP
gateway and WebSockets with simulated runner hosts. It exercises journal reload,
lost stop/activation/restore replies, unfinished native turns, cancellation,
revocation during preflight and recovery, old-generation refusal, queue routing,
failed durable saves, privacy, attachments, pause and deleting the current runner. These checks use no
real model account. The existing 28 multiplayer checks also passed.

Probe context: [the team's committed writer-fencing change](https://github.com/prbe-ai/research-os/commit/95acf9b69c7df0af1ebf56d0ede65584e7e1be0a)
uses authoritative epochs, rejects old writers and retains retry receipts. That
supports the coordination rule; it is not an OpenUI migration implementation.
A later OpenUI-specific lookup found no applicable handoff guide.
