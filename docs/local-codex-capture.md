# Capture a local Codex chat for handoff

Status: the macOS source capture helper and local input fence are implemented.
Real local Codex 0.153.4 was paused, captured, retired and continued through the
existing isolated native runner in a chosen local project. **The ordinary Share
button is not connected to this helper yet.** Legacy host-PTY sharing still has
its broader host permissions.

Example: a local chat keeps its original messages when it continues in Mahit's
chosen project. A separate local chat remains running and is not included.

## Capture and recovery

`LocalCodexCapture` accepts a stable backend terminal getter, local session ID,
move ID and input-drain callback. It has no HTTP entry point and accepts no
browser-selected PID, history path or agent home.

It identifies the selected terminal's live native writer and rollout file using
`localCodexIdentity`, then holds `localChatFence`. New prompts, raw terminal input,
restarts, deletes and attachment injection cannot change the source while held.
A paste already being sent finishes its Return before capture. Cancelling must
not leave half a submitted prompt in the terminal.

The helper records signal intent in a private journal before stopping processes.
It pauses parents first, rescans for children, positively checks process state,
then validates the writer and file identity again. The complete native bytes,
including tool output and compaction records, pass through `codexCheckpoint`.
An unfinished agent turn is refused and the source is restored.

Before retirement, cancellation resumes only the same recorded processes which
this capture stopped. Retirement records its intent before killing the selected
tree and requires observed exit or replacement of each original process before
success. It leaves the old local input fenced. A timeout or an unreadable process
state does not prove success.

A fresh helper can recover the saved operation. Old helper objects cannot
overwrite newer journal state, restore a retired source or clear its input fence.
Operations on the same canonical journal are serialized inside the desktop.
Every signal rechecks process birth and refuses the current server or its
ancestors, including after recovery.

## Remaining Share integration

The backend caller must refuse pending deletion and unstable startup, keep the
grant private while preparing the move, and reuse the selected source session
object. It must register/recover source journals before allowing local writes.
After positively retiring the source, the existing coordinator can activate the
destination; the original visible chat must route to that same shared session.
Only then should the intended recipient be granted access and notified.

This is not yet wired into the public Share flow. In particular, a request made
by an agent to share its own running session needs to finish that turn before
capture, without waiting on itself. The source fence must never be cleared as a
fallback to the old host shell after retirement.

## Evidence and limits

`npm run test:multiplayer:local-capture` builds the backend and runs:

- Nine journal/process tests, including busy turns, lost stop replies, replaced
  PIDs, changed files, unknown state, server-ancestor protection and stale retries.
- Local API and real WebSocket checks for the input fence and an in-flight paste.
- Two real local Codex TUIs with disposable homes and scripted loopback replies.
  A shell and child process are paused with the selected TUI. Cancellation makes
  the original chat usable again. The eventual move preserves its native ID and
  full prior context and writes the chosen project through the isolated runner.
  The other TUI is unaffected. The receiver uses a fake login of its own.

The native test needs Docker with the current multiplayer image and a macOS
Codex 0.153.4 binary. `OPENUI_TEST_CODEX_BINARY` may select that binary.
`OPENUI_TEST_ARTIFACTS` saves its result. It never uses a real user agent session.

Process identity uses PID plus `ps` start time and native file identity checks;
this is not a kernel process-handle guarantee. Capture covers the currently
inspected terminal tree. Previously detached processes, browser tabs and running
services are not made portable by the checkpoint. The chosen-project container
provides the destination's file boundary. Two physical computers and the final
ordinary-chat Share path still need verification.
