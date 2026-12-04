# Pane desktop

Pane uses the Mac system font (SF Pro), with 800-weight display titles and regular-weight chat text. Code and terminal text retain their monospace fonts.

Claude Code and Codex use the same conversation, attachments, tool activity, and composer. New sessions open in Chat. Terminal and split views remain available.

| Shortcut on Mac | Action |
| --- | --- |
| Command N | Choose an agent, folder, and launch options |
| Command Shift 1 | Start a Claude Code chat in the current project |
| Command Shift 2 | Start a Codex chat in the current project |
| Command K | Find commands, including agent launches |
| Command J | Switch between chat and terminal |

Use Control in place of Command on other platforms. Quick launches use the normal installed CLI command and its existing login and permissions. They do not add permission-bypass flags. The New Agent dialog retains its existing options.

The File menu and welcome screen show the launch shortcuts. Repeated keystrokes and concurrent requests for the same agent do not create duplicate launches. A failed launch shows its error without creating a broken chat card.

The bundle identifier, package name, `openui://` links, helper command names, and existing data folders stay stable through the Pane rename.

## Workspace, canvas and timeline

Pane opens on the workspace: your chats as panes, with the chat list on the left. Closing the last pane leaves the empty workspace; nothing switches views behind you.

The chat list is grouped by what needs you: **Needs you** (an agent is waiting or failed), **Working**, **Done** (finished, not read yet), then **Recents**. Pinned chats stay on top. Each row shows the project and what the agent is doing. The list menu still offers Recent and Project grouping.

| Shortcut on Mac | Action |
| --- | --- |
| Shift Command M | Canvas beside your panes |
| Command . | Agent activity |
| Command B | Show or hide the chat list |

The **Canvas** is a side panel over the workspace, not a separate view. Click a card to open that chat as a pane; the panel stays where it is. Drag its left edge to resize it, double-click the edge or use the corner button to expand it, and press Escape or Shift Command M to close it. A pane whose agent is waiting on you gets an orange ring.

The **Timeline** tab of the same panel shows what every agent did: starts, what you asked, tools used, how long each turn took and how it ended. Pane records this for every chat in `recordings/<chat>.jsonl` inside its data folder, on this computer only. It keeps the shape of the work, never terminal output or tool results. Each file is capped at about 2 MB, and deleting a chat deletes its recording. Tools and typed prompts are read from each agent's own record of the chat (Claude Code and Codex transcripts, Gemini's chat file), whether or not the chat is open. Tool arguments and results are never copied.

## Working in a teammate's chat

Each chat's menu has two sharing actions:

- **Share with a teammate…** shares the chat itself, with an optional note. This is the existing sharing; local chats still need a Codex chat and the protected setup.
- **Add to a shared chat…** sends a note, and optionally this chat's conversation, into a chat that is already shared between you and a teammate. It arrives as a message that begins `From <your name>:` and that chat's agent starts on it right away, with its owner's tools. Only shared chats are listed; a teammate's private chat cannot be reached.

If your saved connection is this computer's own sharing service, Pane now starts that service again the first time sharing is needed after a restart. Before, sharing stayed "unavailable" until the connection was removed and added again.

## Browser

The dock shows a page as soon as it can be read (a slow image no longer keeps it blank), gives up on a server that does not answer within 30 seconds, and reports a redirect that lands on a dead address. A link that only starts a download or opens another app leaves the page that was showing in place. A crashed page reloads once by itself. The reload button stops a page while it loads. A closed dock is silent. The page steps aside for every dialog, including Add to Focus and sharing.

## Checks

```sh
./client/node_modules/.bin/tsc --noEmit -p client/tsconfig.json
npm run build
npm --prefix client run test:chat
node --test scripts/test-chat-transcript.mjs
npm run test:chat-api
npm run test:browser
npm run build:electron && node scripts/test-session-recorder.cjs
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/test-recording-route.cjs
node --test scripts/test-local-gateway-restart.mjs scripts/test-multiplayer-chat.mjs scripts/test-add-to-shared-chat.mjs
```

`npm run test:browser` clicks and types in a real window. macOS drops those behind a lock screen, so on a locked Mac run it with `PANE_TEST_SKIP_INPUT=1`.

The tests use fake agents and temporary state. They do not send prompts to a model account.
