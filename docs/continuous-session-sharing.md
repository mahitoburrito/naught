# Share once, stay connected

Status: live chat sync and live item previews are implemented. A native two-way
file-sync client passes a real two-engine test. **Keep in sync**, one-time
approval and checked helper install are wired. The installed desktop can use
its own UI and login against the shared account service. See [native file sync](native-file-sync.md)
and [desktop connections](desktop-connections.md).
Supported isolated Codex chats now expose **Run here** in the existing chat
menu. The native picker, receiving person's own login, durable coordinator and
outbound computer connection are connected. The same native conversation
continues in the chosen local project. An already synced folder is suggested
when unambiguous, and the chat shows its ongoing file-sync state. See
[local project sync](synced-local-projects.md), [native Codex](native-codex-runner.md)
and [session tools](native-session-tools.md).

This is implemented and tested with isolated accounts on one Mac. Two physical
computers, phone/WAN, real login refresh, full attachment/compaction fidelity,
Claude and legacy host PTY moves still need verification or implementation.
The handoff requirements below describe the full target, including those gaps.
The [local Codex capture helper](local-codex-capture.md) now passes a real
local-PTY-to-isolated-project continuation test; its ordinary Share orchestration
is still pending.

The current sharing flow says **Share once. This chat stays connected.** It shows
**Live chat · replies update automatically**, reconnects automatically and identifies the host computer.
Invitations and access changes now push an account-scoped refresh; private
activity does not notify other accounts. Reconnect reads the latest authorized
snapshot, with polling as a fallback and ETags for unchanged chat history.
If a reply arrives during a slow read, one catch-up read follows immediately.
This keeps new replies moving without another Share or Refresh click.

Tests cover missed replies, gateway restart, private activity and revocation,
along with ongoing file edits, restart recovery and the native desktop chat.
The linked implementation reports record the checks. These use disposable
accounts and scripted model replies; native Codex and file-sync engines are real.
They do not prove Mahit's computer or a real provider login.

Example: Ash sends “Fix login” to Mahit once. Both see that same chat in their
own OpenUI. For supported Codex chats, **Run here** continues the native
conversation in his chosen local project.

Entangle is an export/import building block, not the name of a second interface
or a promise of continuous sync by itself. OpenUI owns the lasting share and
live updates; a compatible checkpoint importer would handle a deliberate move.

In the UI, call the continuing connection **Live sync**. Share once; no repeated
exports or invites after an edit. A browser has a **Live preview**; after **Keep
in sync**, the desktop has a local copy whose saved edits travel both ways.
An offline computer shows a waiting message and catches up on reconnect.
Example: Mahit saves `plan.md` twice; both edits arrive without another Share.

The continued native Codex can also start this connection: “send `plan.md` to
Ash” uses `openui_share` from Mahit's chosen project. His file stays connected
after the first send. Chat sharing uses `openui_send_session` and keeps its
separate owner check. No second interface or repeated export is involved.
The recipient can say “keep Ash's `plan.md` here.” `openui_keep_local` makes a
fresh copy inside the current chosen project, where the same agent can edit it;
`openui_local_items` reports its usable project path. No extra Keep click is
needed when the account's Read and Manage agent actions are enabled.

## The experience

1. A session starts private in the existing OpenUI.
2. Ash clicks its small Share button, or says “send this to Mahit.” Sharing
   creates a lasting invitation to this session. It does not need to be repeated
   after each reply.
3. Mahit opens it in his own OpenUI. Anyone with access can read and prompt.
   Their fonts, panels, canvas positions and interface code remain personal.
4. Messages, agent output, task state and invitations update live. Reconnecting
   catches up from the last saved update.
5. The chat identifies the active host. **Run here** moves a supported native
   Codex agent. On first use, Mahit chooses a project folder and uses his own
   agent login. The same OpenUI session stays open while execution changes host.
6. Only the chosen file or folder is eligible for file sharing. **Keep in sync**
   creates a fresh local copy. Saved file changes then sync automatically.
   Conflicting edits are preserved for review. A general UI for mapping an
   existing project folder remains proposed.
7. The owner can remove a person from Share. Future updates and prompts stop;
   a copy that the person already received cannot be erased remotely.

No additional shared-workspace box is needed. Keep the current Mine and Shared
views and the same SessionChat component. Use plain connection labels:
**Up to date**, **Reconnecting**, **Changes to review**. “Up to date” must refer
to the particular stream being displayed; chat being current does not mean that
local project files match.

## One conversation, one active agent

A shared OpenUI session has its own durable identity. Native Claude or Codex
session IDs and local folder paths are device-specific bindings beneath it.
Moving execution must not create a different visible chat or change its owner.

Both people can prompt the active agent. Prompts enter one ordered queue. For
the same linear conversation, only one agent runner executes at a time. This
avoids two machines appending incompatible native histories or editing against
different project states without noticing.

**Run here** is a checkpoint handoff:

1. The existing runner finishes or is explicitly interrupted. New prompts wait.
2. It saves a complete conversation checkpoint and a manifest of the explicitly
   shared project files, including relevant uncommitted changes.
3. The recipient checks what will change in the chosen local folder. Existing
   edits are preserved; conflicts require a decision. Dependencies, local
   services and tool configuration are checked on the destination.
4. The destination restores a supported native session using its own login,
   tools and file permissions. No sender credentials travel.
5. Once the destination is ready, the server changes the active runner and
   releases queued prompts. Both interfaces continue showing the same session.

A failure before retirement cancels safely and can restore the source. Once
retirement begins, recovery must finish the saved move or stay stopped; it must
never guess that the old computer has stopped because its reply is missing.
Never silently substitute a new agent with an incomplete summary for a promised
native resume. If a provider/version cannot resume faithfully, explain that and
offer an explicit new continuation with the saved context.

Saved conversation state can move. Running shell commands, terminals, memory,
open browser state and services are not made portable by copying transcripts.

Independent simultaneous local agents are a different mode: explicitly branch
the work and later merge chosen results. Offline reading remains possible from
a local copy; execution cannot silently take over an unreachable runner.

## What stays local and what is shared

| Data | Rule |
| --- | --- |
| Selected session chat, agent events and task state | Live updates to named members only |
| Selected project files | Automatic versioned sync inside an approved shared folder; review conflicts or existing-folder mapping |
| Personal layout, font and UI extensions | Per-person storage and updates |
| Agent instructions that change the shared run | Session state, visible to its members |
| Passwords, API keys, SSH keys and unrelated directories | Never included in a handoff |

File sync operates on a locally approved project root and explicit file set.
Do not copy an entire home directory or an agent's whole configuration folder.
Treat symlinks, absolute paths, parent traversal, executable project hooks and
credential files as separate boundary checks. Preview/redaction helps identify
secrets in transcripts but is not a guarantee that all sensitive text is found.

Applying a checkpoint to an existing folder compares its expected base hash to the local file. If the
file changed in the meantime, applying it stops with a conflict. Retries do not
overwrite fresh work. Deletions are explicit changes, and applied versions have
recoverable backups. Never synchronize native Git internals between running
working copies.

## Shared core, personal interfaces

Keep authentication, access checks, session identity, agent operations and the
event format in a maintained common core. Each person can have their own UI
package that uses that core: different components and layouts, not just themes.
Changing a personal interface must not change another person's UI or grant
access to more sessions or tools.

Installed OpenUI builds now consume the same remote account API while keeping
their own UI code, cards and appearance. Per-account preferences also remain
separate. An in-app system for editing and distributing personal UI extensions
is a separate piece; it is not implemented by this document or by Entangle.

## Building blocks and constraints

Probe searches for OpenUI ongoing sync and local continuation found no existing
implementation to reuse. The matching results were unrelated continuation
handles and older OpenUI UI work.

The current repository already supplies per-session grants, invitations,
same-chat prompting, revocation checks and personal layout/preferences. Its
local bridge forwards to a single original host; its legacy `/handoffs` route
copies only a task note. Neither is a cross-machine transcript/file handoff.

- [Syncthing](https://syncthing.net/) is the recommended first folder-sync
  engine behind OpenUI's per-item grants. A disposable three-process evaluation
  passed automatic edits, reconnect, conflict preservation and exclusion checks.
  See the [research and test report](../../../openui-research/multiplayer-sync/recommendation.md).
  It does not replace session permissions, agent coordination or native resume.
- [Entangle](https://github.com/gowtham-sai-yadav/entangle) provides a useful
  single-session export/import model, path remapping and encrypted transfers.
  It does not supply continuous collaboration or the recipient's project files.
  Evaluate its compatibility in disposable agent homes before embedding it.
- [Claude Agent SDK session storage](https://code.claude.com/docs/en/agent-sdk/session-storage)
  documents resuming transcripts across hosts. Store keys/working directories,
  SDK versions and local credentials matter. Its mirror can lose failed writes,
  so a handoff must verify a durable checkpoint before changing runner. File
  checkpoint backups are not mirrored by that store.
- [Automerge](https://automerge.org/) is a candidate when editable app data must
  work offline and merge across peers. It does not order external agent actions,
  synchronize arbitrary project folders, or supply session permissions.
- [Webstrates and malleable-software research](https://www.inkandswitch.com/essay/malleable-software/#sharing-data-between-tools)
  demonstrate different personal interfaces over shared live data. Apply that
  separation within the current OpenUI rather than replacing its interface.

Use a small authenticated sync service on an existing machine. It stores only
explicitly shared session records and handles notifications. Computers make
outbound connections; no teammate receives a general remote shell or arbitrary
file proxy. Richard's dev box is a possible host after capacity and isolation
are addressed, not a prerequisite for the design. No new paid service is
required for a prototype. Agent usage still uses each person's existing plan.

The service needs an ordered event log, durable cursors, deduplication IDs,
bounded queues and acknowledgements. File checkpoints reference immutable
content hashes. A server-issued runner generation fences stale runners: losing
the execution lease prevents new tool actions, and changing hosts requires
positive release or proven termination. A timeout alone cannot prove that the
old machine stopped changing files.

Transport encryption and per-session access are required. End-to-end encryption
against the relay administrator is a separate capability; the current gateway
does not offer it. A local agent also needs enforced file/tool boundaries:
hiding unrelated sessions from the UI does not constrain its shell or tools.

Phones are another interface to the same session. The machine executing the
agent must stay awake; a notification relay does not supply agent compute.

## Verification before calling this ready

- Two separate users and agent homes see only the session explicitly shared.
- A reply appears in both personal UIs without resending the invitation.
- Reconnect and service restart recover acknowledged events without duplicates.
- Run-here moves a supported native conversation and selected files to another
  project path, using the recipient's login; the source login is absent.
- A simultaneous prompt or interrupted handoff cannot start two active runners.
- Local edits, conflicting changes, deletions and symlinks are handled without
  silently overwriting unrelated work.
- Revocation during a transfer, queued prompt or reconnect stops future access.
- Changing one person's interface leaves the other person's interface intact.
- A phone can prompt the same runner and displays an honest offline state.

Use disposable files and accounts for the first full run. No real session is
sent or native agent state changed by writing this design.
