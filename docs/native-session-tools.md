# OpenUI tools inside a continued chat

The receiving Codex gets a fixed local MCP server with two tools:
`openui_context` and `openui_send_session`. The first reports the original public
OpenUI session ID, native thread ID and container project path. The second sends
that exact chat to a named member and uses the existing inbox notification.
Neither tool accepts another session ID or exposes other chats, account keys,
the host filesystem, or personal settings.

Example: after moving an owned chat to your own desktop, say “send this to
Mahit.” With agent sharing enabled, the chat is shared once and future replies
keep syncing.

The gateway supplies the authenticated prompt sender separately from the text.
The device protocol checks this field; a caller cannot set it in the HTTP body.
Inside a running native turn, a different person's steer removes sharing
authority for the rest of that turn. A new turn gets its own sender. The desktop
then requires that sender to match its current account, checks the exact active
runner binding/generation, and honors the account's Agent tools switch. The
gateway checks the switch again at the final mutation and enforces ownership.

The fixed server exposes only these two tool names. Their per-tool MCP
approval setting is `approve`, because OpenUI performs the owner, sender and
current Agent tools checks itself. This setting does not apply to any other MCP
server or native command; the send tool is correctly marked as a write.
Codex's [MCP configuration](https://learn.chatgpt.com/docs/extend/mcp) documents
this per-tool control. The native initializer checks both tools loaded before
reporting ready.

The container has no OpenUI login key. Its fixed MCP process uses the existing
private Unix socket; native agent shell commands are denied that socket and
the saved runner config. Only two named calls cross it. The native tool queues
a bounded request; the desktop claims it once and returns the result. A lost
reply is reported as unconfirmed, with a direction to check Share before retrying.
It never silently repeats an invitation.

This uses the existing MCP configuration when resuming the same native thread.
The installed Codex 0.153.4 schema exposes dynamic tools on thread creation;
it does not expose a dynamic-tool replacement field on resume. The
[official App Server docs](https://learn.chatgpt.com/docs/app-server#start-or-resume-a-thread)
describe restoring saved threads and required MCP startup. No new chat or
summary substitutes for the original history.

Current scope: sharing must be requested by the signed-in owner on the active
desktop. An owner prompting a runner on someone else's desktop cannot borrow
that desktop's identity; their existing UI Share still works. File publishing,
arbitrary account tools and a gateway-issued permission for that remote-owner
case remain additional work. Claude and legacy host PTYs use separate paths.

Probe context: the first search returned other applications. The more specific
search and its retry were degraded and uncurated, so they did not establish a
matching team design. The implementation is grounded in this repository's
existing per-session grants, Agent tools switch and checked runner transport.

The native suite exposed an intermittent Codex instruction-reader failure:
`bwrap: Can't remount readonly` for a protected project directory. Its underlying
race is not established. On this exact resume error, the same app-server checks
that no thread is loaded, then retries the identical resume once. Any loaded
thread, unknown state, lost reply or repeated failure stops that retry path.
The existing filesystem profile remains in force. A fresh Probe search found
no matching team fix for this error.

Verification is recorded with the implementation artifact after the real native
flow passes. Tests use isolated fixture accounts and scripted loopback model
replies, never real provider credentials or paid requests.
