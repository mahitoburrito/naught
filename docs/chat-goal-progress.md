# Goal progress in chat

A chat with a Codex `/goal` keeps a small progress strip above its message box.
It shows the objective, its real state, tokens used and time spent. A goal with
a token budget also shows that budget's use. It never guesses task completion.
Example: `Goal · Working · 12K / 50K tokens · 2m`.

The same strip appears in local, shared and phone chats. A normal chat with no
goal gets no extra UI. Paused, blocked, limited and complete are distinct states.
If a connection fails, the last snapshot is labeled “Last saved progress”.
Ending shared access clears it.

Codex stores current goal state in `goals_1.sqlite`, separately from its chat
rollout. The host reads only the already-resolved chat's `thread_id`, using a
read-only SQLite connection. Goal changes are part of the transcript ETag, so
polling updates progress even when no new message was written. No endpoint
creates, changes or resumes goals. Automatic goal continuation instructions are
hidden from the human conversation.

The installed Codex database schema is a local integration, not a promised
public API. Missing/unsupported storage leaves chat working and marks a saved
transcript goal as stale. Updated runner images include the same reader;
older running images can only provide any goal snapshot present in their chat.

Checks:

```sh
npm run build
ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/test-goal-progress.cjs
node --test scripts/test-chat-transcript.mjs scripts/test-multiplayer-chat.mjs
npm --prefix client run test:chat
docker build -t openui-multiplayer:1 resources/multiplayer
node --test scripts/test-goal-runner.mjs scripts/test-codex-runner-host.mjs
```
