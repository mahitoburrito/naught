# Continue the same chat on another runner

Status: real Codex now moves through the shared-session gateway. It keeps the
native chat ID and earlier context, works in the receiving project, and keeps
the same service process when the gateway restarts. Both the direct adapter and
the [outbound paired-device socket](paired-runner-transport.md) pass this path. The tests use two isolated
runners on one Mac and scripted model replies. No real model account is used.

Example: Ash starts a chat. Mahit's runner continues it and writes `plan.md` in
his chosen project. Both people still use the same OpenUI session ID.

## The local adapter

`CodexRunnerHost` implements the gateway's trusted runner interface. Its private
local journal binds each runner to an owner, an immutable Docker container ID,
a native thread, a generation and a move. It records cancelled moves and retired
runners. A late retry cannot recreate a missing pinned container or revive a
retired one. Failed journal writes stop further operations.

An existing isolated source must contain exactly one saved Codex JSONL thread.
Discovery reads the full bounded identity record, which contains Codex's base
instructions: the live test's first record is 22,028 bytes. The former 16 KB
reader was too short. The complete checkpoint remains limited to 32 MB.

Capture freezes the entire source container. A repeated capture can read that
same frozen snapshot. Cancellation can unfreeze it; a refusal before freezing
leaves it alone. Retirement positively removes the exact container, including
all background commands. Its local project and login volumes are preserved.

The receiving adapter creates a fresh isolated container. Its optional
`createWorkspace` hook can mount the recipient's explicitly selected local
folder using [the saved local project binding](local-runner-projects.md).
`validateWorkspace` checks that choice before received-runner commands. The
required `prepareWorkspace` callback prepares this computer owner's own login
and any selected attachments. These are trusted local callbacks, never paths
supplied by another member; setup must be idempotent and execute no project
code. The returned project path must resolve inside `/workspace`.

Read-only `codex features list` validates the receiver's model settings before
the source retires; reserved built-in provider IDs cannot be overridden. The
normal provider path then checks `codex login status`. The native connection
explicitly chooses the receiver's provider. The test uses different source and
receiver providers, a fake receiving login and a local model endpoint with
external model traffic blocked. No sender login,
Codex configuration directory or host MCP server is copied in a checkpoint.

## The native connection

The image includes `codex-runner.cjs`. It starts one Codex app-server for one
native thread. A private Unix socket accepts only status, transcript, idle and
prompt actions. Every action must match the native ID and generation. There is
no exposed TCP port or general process/tool proxy. An exclusive local lock
prevents a second service from starting for that container.

Only activation starts this service. It checks the returned native identity,
working directory and loaded-thread list. It uses the receiver's project and
the existing fixed network proxy. Its [protected workspace profile](native-runner-login-privacy.md)
also denies agent reads of native login and control files. A real permission
probe runs before the source retires; checked state is recorded in the local
journal and older unprotected receiving services cannot accept new prompts.
The live test executes a real native `exec_command` that changes the
chosen file. Docker remains the boundary against other host files and networks.

An idle prompt starts a turn. During a running turn, a prompt uses native steer
with that exact turn ID. Prompt IDs are checked within this live service; a
different payload cannot reuse an ID. The current gateway does not yet carry a
durable user prompt ID through every reconnect, so this is not an exactly-once
delivery claim for all lost HTTP responses.

The native service remains alive when the gateway process closes. Reopening
the gateway reads the journal and reconnects to that same process. A stopped
service or a full Docker/OS restart still needs recovery UX; it is not silently
treated as permission to start another agent. Transcripts are read from the
native file with a 2 MB UI tail limit; checkpoints keep the full bounded file.

## Evidence and remaining work

Build the image with `npm run multiplayer:image`, then run
`npm run test:multiplayer:native-runner`.

The real path checks preserved native history, source retirement, an actual
write inside the selected project, both members prompting the same active turn,
a busy move refused without stranding chat,
the same native service PID after gateway restart, stale generation/thread
rejection, protected login and control paths, refusal of an older unprotected
record, no general command endpoint, and another checkpoint after continuing.
The login case checks missing-login/invalid-config refusal, no activation, and no recreation after
retirement or discard. The tests clean up their own containers and files.

The signed-in desktop connector and scoped runner transport are implemented.
The saved per-chat folder, native picker, receiver login and small **Run here**
action are wired into the existing Electron canvas. The continued chat also
gets [scoped OpenUI session tools](native-session-tools.md).
Validate two physical computers, phone/WAN access, saved attachments, native
account resume and provider-generated compaction. Claude and legacy host PTYs
still need their own path. Legacy shared host agents retain broad host tools;
this adapter does not sandbox those existing processes.

Probe context: [the team's per-session connection fix](https://github.com/prbe-ai/imessage-coding/pull/28)
found that one shared app-server attributed work to the wrong native session.
This adapter uses one service and checks the exact loaded thread. The later
metadata search had no useful implementation detail. The native protocol is
described in the [official App Server documentation](https://learn.chatgpt.com/docs/app-server);
the installed 0.153.4 schema and live checks establish the behavior used here.
