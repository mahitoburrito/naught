# Moving a native Codex session

Status: native capture and staging work inside isolated runners. The same Codex
thread can resume in a second runner with its earlier model context. A durable
shared-session coordinator is wired into the gateway. A [real local Docker
adapter](native-codex-runner.md) now moves and resumes that same native thread
through the gateway. Paired-device transport and **Run here** UI remain unwired.
The existing Share action still runs the agent on its original host.

Example: a test Codex completed Ash's turn. Another isolated Codex resumed that
same native ID and completed Mahit's next turn. The old runner stayed paused.
Both used scripted model replies on one Mac. No real model account was used.

## What the implementation does

`captureCodexCheckpoint` keeps the full native JSONL bytes. It preserves tool
results, native context, usage records and compaction records; it never uses the
shortened UI transcript. A checked envelope holds the byte count, SHA-256 hash,
native ID and Codex version. The receiver re-derives every field from the bytes.
An altered path, hash, identity, version or incomplete record is refused.

`MultiplayerSandbox.checkpointCodex` locates one exact native ID inside its
isolated container and pauses the whole container before reading. Background
commands pause too. It reads a bounded Docker archive into memory, accepting
one regular file without extracting archive paths or following links on the
host. If validation fails, it restores the source's previous running state.
A successful capture leaves the source paused for the future coordinator.

`MultiplayerSandbox.stageCodexCheckpoint` writes that one file into a receiving
isolated runner. It refuses an existing session directory with saved sessions,
preserves the recipient's own login file and never copies the sender's login or
configuration directory. Staging does not start an agent or change who owns the
shared OpenUI session. It does not copy project files.

The receiving runtime must override `cwd` and `runtimeWorkspaceRoots` with its
locally chosen project. Past messages and source paths remain historical data;
they do not grant access to those paths. The receiving Docker container provides
the file/network boundary. A native host's ordinary `workspace-write` setting
alone is not a guarantee against reading unrelated host files.

## Evidence and compatibility

Run `npm run test:multiplayer:checkpoint` with Docker running and the existing
`openui-multiplayer:1` image built. The suite uses the real Codex 0.153.4 binary
in two isolated containers. Its local model endpoint returns scripted replies.

It checks complete native bytes, canonical filenames, corrupt envelopes,
unfinished turns, archive links and no overwrites. The real runner test checks
source freeze, rollback after a refused capture, unchanged native thread/turn
IDs, a new working directory, the recipient's own login file and the outgoing
model context after resume.

The fixture stores a 99,000-character tool result. Codex presents 48,024
characters of it to both the source and receiving model, with identical hashes.
The checkpoint itself retains all 99,000 characters. This proves no additional
handoff loss in that case; it does not remove Codex's normal context limits.

The installed protocol differs from parts of the current online reference:
new threads use paginated history, and a generic `checkpoint.jsonl` filename
cannot resume a paginated thread. The receiver uses a canonical
`rollout-<timestamp>-<native-id>.jsonl` name and paginated thread reads. The
experimental `thread/resume.history` field is marked cloud-only in the installed
schema, so this implementation does not use it. The broad protocol is described
in the [official App Server documentation](https://learn.chatgpt.com/docs/app-server).

Supported capture is deliberately version-checked to 0.153.4. Unknown record
types, child-session trees, other versions and sessions over 32 MB are refused,
not silently summarized. The byte codec preserves compaction records, but the
real runner test has not yet exercised a provider-generated compaction or
cross-account encrypted reasoning. These remain compatibility checks before
exposing a general native move to users.

## Work still required

The [runner coordinator](session-runner-coordinator.md) keeps the same public
OpenUI ID and fences prompts during a move. Its durable journal and gateway
routes pass tests for retries, lost replies, cancellation, access removal and
journal reload. The real Docker adapter now connects these primitives and keeps
the receiving service alive across a gateway restart. The paired-desktop file
and login setup still needs wiring. A timeout
alone cannot prove the old runner stopped.

The selected project files must be current on the receiver before activation.
Attach the existing scoped file-sync binding, preserve conflicts and use the
recipient's own agent login and local tools. A user agent's arbitrary host MCP
servers must not become reachable from the shared runner.

Legacy host PTYs need a separate safe capture/stop path. These isolated methods
do not sandbox existing shared native host agents. Claude support, native
account login/resume checks, two physical computers and phone control remain
outside this checkpoint test. Keep the current UI until the full move is ready.

Probe context: the current lookup found a run-recovery test that retains the run
ID and refuses a second live writer. That is a useful coordination rule, not an
existing native agent migration implementation. Later format lookups found no
applicable native checkpoint guide. See the [recovery tests](https://github.com/prbe-ai/research-os/blob/5fdbdd132c1d4458ee1bea1dbdf2ccc7affbc358/agent/tests/test_run_resume.py).
