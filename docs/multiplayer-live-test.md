# Live multiplayer check

2026-09-07: passed against the installed Codex CLI 0.153.4 and its normal login. The complete unattended run took 17 seconds. These were real model replies, not a fake terminal or canned server responses.

- Created disposable Ash, Mahit, and outsider accounts through setup and invite endpoints.
- Started one native Codex agent in a temporary folder and kept a second native session private.
- Ash sent a prompt, shared that same session, Mahit prompted it, and Ash followed up. Both accounts saw all three actual replies in one unchanged Codex conversation.
- Mahit received an inbox alert. A gateway restart and fresh login preserved the alert and conversation.
- The outsider could not see the shared chat. Mahit could not open the private session, host file browser, or raw terminal.
- Removing Mahit's access closed the live socket and blocked further reads and prompts. Ash's original chat remained intact.
- Deleted only the disposable native sessions, Codex transcript, account files, and test server processes. Cleanup also removes this fixture's temporary folder trust entry. The running main OpenUI app was untouched.

Example: Ash's `OPENUI_ASH_READY`, Mahit's `OPENUI_MAHIT_JOINED`, and Ash's `OPENUI_ASH_FOLLOWUP` each received their matching real assistant reply.

The first exploratory run exposed two startup issues: the current Codex banner no longer has a `permissions:` line, and macOS reports `/var` folders as `/private/var`. The fixes recognize the current composer and match canonical folder paths. Two readiness regression tests also reject trust, login, and approval menus.

Run again with `npm run build:electron && node scripts/test-multiplayer-live.mjs`. This is an opt-in live model test and uses the existing CLI login. It creates no Docker agent and copies no credentials. Setting `OPENUI_LIVE_UI_MANIFEST` to a temporary file keeps a separate fixture open for a recipient UI test; that private manifest provides the completion file to release cleanup.

This checks sharing one real local Codex chat. It does not claim that a remote participant's prompts are sandboxed beyond the shared agent's existing permissions. The fixture deliberately runs Codex with read-only file access.

An independent agent also completed a recipient UI run in a separate Electron QA window: Mahit signed in, opened the inbox and same chat, sent a prompt, and received the real reply `OPENUI_UI_MAHIT_OK`. Reload preserved all eight messages and Mahit's unsent draft. Changing font size from 14 to 20 visibly enlarged chat. Switching between Ash, Mahit, and the outsider kept drafts separate. Live revocation removed the chat, composer, shared card, and inbox entry. The QA window closed, and the held fixture then passed its final automatic revoke checks and cleanup.
