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

## Checks

```sh
./client/node_modules/.bin/tsc --noEmit -p client/tsconfig.json
npm run build
npm --prefix client run test:chat
node --test scripts/test-chat-transcript.mjs
npm run test:chat-api
```

The tests use fake agents and temporary state. They do not send prompts to a model account.
