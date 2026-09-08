# Remember local logins without sharing a live credential

The native **Run here** flow is wired into the existing chat menu. It uses the
native folder picker, per-chat Codex sign-in and durable runner coordinator.

The desktop should ask for a project once and keep the existing shared chat UI.
If that local chat has no Codex login, show Codex's device-code sign-in inside
the small setup state, then continue the move after sign-in succeeds. No API
key purchase is required by this flow; it uses the user's own Codex account.

## Why not copy the desktop's main login into every agent?

The [official auth guide](https://learn.chatgpt.com/docs/auth/ci-cd-auth)
explicitly limits a managed `auth.json` to one runner or serialized workflow
stream. Another concurrent consumer can rotate its refresh token first. It
also says to preserve a runner's refreshed file rather than overwriting it
with the original seed. A global copied cache, or one cache mounted into many
concurrent runners, is therefore not the intended integration.

Probe found a [similar refresh race in the team's own MCP OAuth server](https://github.com/prbe-ai/prbe-backend/commit/96fbd78acfb0e808320107cff4f1a9b06b7ade87):
parallel Claude sessions sharing a keychain caused reauthentication. That fix
changed the team's token server. It cannot change OpenAI's token service.

The installed Codex 0.153.4 protocol supports `chatgptDeviceCode` through
`account/login/start`, returning a login ID, verification URL and user code.
Its `chatgptAuthTokens` variant is explicitly marked internal-only; do not use
that as a shortcut. Do not implement a custom OAuth refresh client.

## One remembered login per local chat

Use a separate native sign-in per origin, OpenUI account, local computer and
public chat. Parallel chats have independent managed login sessions. This
means one initial Codex sign-in per local chat, which is more friction than a
single account-wide login; keep that limitation visible rather than promising
unsupported automatic credential reuse.

A native setup container can complete sign-in with no project mounted and no
agent turn running. Its private home volume holds the resulting auth file.
After sign-in, positively stop that container and remember its home volume as
the credential source for this local chat.

For a move into a fresh receiving container:

1. Require a previously selected project for this public chat.
2. Require positive evidence that this local chat's previous login/runner
   container is gone. An unreachable Docker daemon is not proof of that.
3. Copy only its current `auth.json` from the retained private home volume into
   the fresh receiving home. Never copy its config, plugins, histories or the
   main desktop's `.codex` directory.
4. Persist the new credential owner before allowing activation. Retry must
   not overwrite a live runner's refreshed file. Keep enough durable transfer
   intent to recover a stopped copy without guessing.
5. Let native Codex refresh and save credentials normally in that private home.
   Retirement already preserves that volume, so the next move back can use its
   latest file without another sign-in.

Copies are local and exclusive, not across users or computers. Moving a chat
to Mahit's computer uses Mahit's separate login. Keys never enter a renderer,
gateway request, shared file item, notification, checkpoint, or test log.

## Existing UI and account checks

Add **Run here** to the existing chat's small options menu for supported native
Codex sessions, including recipients. Keep the same `SessionChat`. The native
directory dialog explains that members of this chat can ask the agent to edit
the chosen folder. Future moves reuse that selection.

The local controller must capture and recheck the desktop connection, account
and public chat around the picker, native sign-in and move request. Changing
accounts cancels pending setup; a late callback cannot act as the new account.
Only the trusted installed renderer can open a picker or begin sign-in.
Remote session messages cannot choose local paths or start local login flows.

The move uses its existing durable request ID and waits for its receipt. A
lost response does not mean retrying a prompt or inventing a new move.

## Verification

`test-desktop-local-runners.mjs` moves a real native thread gateway → Mahit →
Ash → Mahit through outbound device connections. It verifies that the real
selected project changes, native identity/history survive, each account keeps
its own login, and returning reuses the previous project/login selection.
Account changes during the picker cancel setup; an uninvited account never
reaches the picker. Native login tests cover completion, cancellation, URL
validation and recovery after a lost stop reply. Credential refresh is simulated.

`test-run-here-desktop.mjs` runs the actual Electron main process and current
white/glass renderer. It clicks the recipient's one-item **Run here** menu,
adopts the embedded gateway cookie after verifying the account, and sends a
prompt through the same chat to change the selected folder. The native dialog's
scope text is checked; selecting its folder is scripted. The model runs on
loopback and uses fake credentials. No paid provider requests or real desktop
auth files are used.

This is one Mac with isolated containers, not proof of two physical computers
or phone/WAN use. Real device-code authentication and provider token refresh
still need validation. An expired remembered login needs a reauthentication
flow. Legacy native PTY sessions and Claude continuation are not moved by this
integration. “Keep in sync” remains the separate saved-file sync action; moving
a runner does not automatically start syncing its selected project folder.
