# The work log

Pane keeps its own record of the work so it can be found and reused later:
what was asked, what was answered, and what was decided.

Example: three weeks from now someone asks "why SSH and not a public port?".
Search the log for `ssh port` and the decision comes up, with the chat it was
made in.

## What is kept

| Kept | Not kept |
| --- | --- |
| Every question and answer in Claude, Codex and Gemini chats | The output of tools (file contents, command output) |
| Which tools ran, with one line about each | Console scrollback |
| Decisions and notes, with the chat, folder and date | |

- A chat's record stays after the chat is deleted. That is the point: old work
  stays findable.
- Records are plain files under `.openui-desktop/worklog/`, readable only by
  you (`chats/<id>.json` and `notes.jsonl`). On a [Pane server](server.md) the
  log lives on the server, so everything run there lands in one place.

## With a team

Sign in under **People**. From then on:

| | Who sees it |
| --- | --- |
| Decisions and notes | Everyone on the team, with the author's name |
| Conversations | Only you, on your computer |

Example: Mahit writes "Use Postgres, because the data is relational." Your Log
shows **Mahit · Pick a database** with that text. You cannot open his chat.

- Your decisions and notes are sent to the team log by themselves, within a
  minute, and at once when you open the Log. Only the folder's name goes with
  them, never the path on your computer.
- Signed out, nothing leaves your computer. The Log says which it is.
- An entry can be taken back by its author or by the workspace host
  (`DELETE /api/multiplayer/log/<id>`; there is no button for it yet).
- Agents see teammates' decisions in `pane log search` once you switch on
  agent tools under People. They use the agent's own key, never your sign-in.

## Reading it

Open **Work log** in the left rail, or the **Log** tab of the side panel.

- With the search box empty you see the latest decisions and notes.
- Type to search decisions, notes and every kept conversation. Every word must
  appear. Decisions come first.
- Click a row to open its chat. A row marked "chat deleted" has no chat to
  open; its text is still there.
- The box at the bottom writes down a decision for the chat you have open.

## Writing to it

Conversations are copied by themselves. Decisions are written on purpose, by
you (the box above) or by an agent:

| Command | Does |
| --- | --- |
| `pane log decision Use an SSH tunnel, because nothing new is exposed` | Saves a decision against this chat |
| `pane log note The staging database is reset every night` | Saves a note |
| `pane log search ssh tunnel` | Finds past decisions, notes and conversations |
| `pane log recent` | The latest decisions and notes |

Agents do not log decisions unless told to. Tell one in a message, or add a
standing line to your agent rules, such as: "Before starting, run
`pane log search` for this topic. When you decide something, run
`pane log decision` with the decision and the reason."

## Limits

- Decisions are not picked out of a conversation by themselves yet. Someone,
  a person or an agent, has to write them down.
- A conversation is copied when Pane reads it: while its chat is open, and
  while a Gemini chat is working. A chat that was never opened is not copied.
- Search is plain word matching, newest first. It does not understand meaning.
- Conversations are per Pane install: two laptops keep two sets. Decisions
  and notes are shared through the team's account service.
- Decisions go to the team only while the Pane window is open and signed in.
  A [Pane server](server.md) with no window open sends them the next time
  someone connects.
- Every decision and note written while signed in is shared. There is no
  "keep this one private" switch yet.
- Anything typed into a chat is copied as written, including a pasted secret.
  Remove a chat's record with `DELETE /api/worklog/chats/<id>` from the app;
  there is no button for it yet.
- Checked with a real server, a real account service with two members and the
  real command (`scripts/test-work-log.cjs`, `scripts/test-team-log.mjs`).
  Not yet run against live agent chats or two real computers.
