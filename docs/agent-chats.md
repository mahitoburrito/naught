# An agent that starts other agents

Any agent in Pane can start other chats and steer them, after you say yes.

Example: you tell Gemini "have Codex on Astra fix the login bug". Gemini asks
to start one chat. You press **Allow 1 chat**. A Codex pane opens beside it
with that task, Gemini waits for the answer, and reports back to you.

## What you see

- **The ask.** A card at the top of the asking chat: "Gemini wants to start 3
  chats", with its reason, and **Allow** / **Don't allow**. The chat also moves
  to **Needs you** in the chat list. Nothing starts until you answer.
- **The count.** The number is a budget. Three allowed means three starts. For
  more, the agent has to ask again.
- **The panes.** Each started chat opens beside the chat that asked for it, in
  the same folder, named from its first message.
- **Hiding them.** The small branch chip in the asking pane's header shows how
  many it started. Click it to hide every started chat from the panes and the
  chat list; click again to bring them back. The chat list's ⋯ menu has the
  same switch. Hidden chats keep working.

## What the agent types

Pane puts a `pane` command on the PATH of every agent it starts. Tell the
agent to use it, for example: "use `pane chats` to run this in two Codex chats".

| Command | Does |
| --- | --- |
| `pane chats request 3 compare three fixes` | Asks you, and waits for your answer |
| `pane chats start codex --model <id> Fix the login bug` | Starts one chat, prints its id |
| `pane chats wait <id>` | Waits for its answer and prints it |
| `pane chats read <id>` | Its state and last answer |
| `pane chats send <id> Now add a test` | Sends it another message |
| `pane chats list` | What it started, and how many it may still start |

## Limits

- Answers can be read from Claude and Codex chats. A Gemini chat can be started
  and sent messages, but Pane cannot read its replies yet.
- An agent only sees and steers the chats it started itself.
- The ask is a leash, not a wall. An agent runs as you and could start a CLI by
  hand in its own shell. What this adds is that chats started the proper way
  are asked for, counted and visible.
- Allowances are forgotten when Pane restarts. The agent asks again.
- Checked with a real server and the real command, using stand-in agents
  (`scripts/test-agent-chats.cjs`). Not yet run with live Claude, Codex or
  Gemini, or from the packaged Mac app.
