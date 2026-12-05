# Pane tools

| Command | Opens |
| --- | --- |
| `/claude` · ⌘⇧1 | Claude Code, in the current or last folder |
| `/codex` · ⌘⇧2 | Codex, in the current or last folder |
| `/gemini` · ⌘⇧3 | Gemini, in its console (it has no chat view yet) |
| `/agent` · ⌘⇧N | The last agent, with its saved setup |
| `/focus` · ⌘O | A list of every chat. Enter adds one to Focus; ⇧Enter keeps choosing; ⌘Enter also pins it |
| `/editor` | Project files beside the chat |
| `/browser https://example.com` | The page in Pane's browser |
| `/research` | Existing research runs and metrics |
| `/canvas` · ⇧⌘M | The canvas of every chat, in a panel beside your panes |
| `/timeline` | What every agent did, newest first |

On Windows/Linux, use Ctrl instead of ⌘. The command palette also lists these tools.

In Focus, ⌘W closes the chat pane in front (the chat keeps running) and ⇧⌘⌫ asks to delete it. ⇧⌘W closes the window. Each row in Chats has two buttons on hover: **+** adds the chat to Focus and the pin keeps it there. A pinned chat is always in Focus; removing it from Focus unpins it.

While any agent is running, Pane holds off idle sleep (File → Keep Mac Awake While Agents Run). The display can still sleep, and closing the lid still sleeps the Mac.

The browser opens by itself only for a line that announces a page, such as `Local: http://localhost:5173/`. Addresses inside commands and API calls never open it.

For example, `/codex Build a timer` opens Codex with “Build a timer” as an **unsent draft**. Nothing runs until you send it.

Quick launch remembers each provider's observed model, effort, approval mode, and Codex sandbox. It uses the actual selected folder (including a worktree), then the most recent folder, then the app's starting folder. If a saved folder is gone, it asks you to choose one. Provider settings stay separate. Custom CLI flags and additional repository options remain in the full New Agent dialog.

The editor uses [CodeMirror](https://codemirror.net/examples/basic/). Open an existing text file under 1 MB, edit, and press ⌘S. Unsaved edits stay local. Switching files asks whether to save or discard; an external file change blocks a stale save. Binary files and paths outside the chosen folder are refused.

New or resumed local Claude/Codex processes receive the `pane_browser` MCP tool for Pane's own visible browser. This uses [Electron's browser API](https://www.electronjs.org/docs/latest/api/debugger). It supports open, status, read, screenshot, click, type, and scroll. The bar shows the page address, owning chat, and last action. Closing or covering the panel blocks further actions. One agent owns the browser at a time; another must explicitly open a page to take control. It does not mirror Chrome, ChatGPT, or other apps' separate browsers.

The helper also supports `openui-control browser help` when installed on PATH. The MCP tool is attached per process; no global agent config is overwritten.

Research viewing is read-only. `/research` opens the existing run viewer; its browser button opens the Research website. This does not launch training or create runs.

## The browser, for building web pages

Pane's browser sits beside the chat. Claude and Codex can use it while you watch.

Example: "open localhost:5173 at phone size and tell me why the menu is
broken". The agent opens the page, sets the size, reads the console, and
answers with the error it found.

| The agent can | With |
| --- | --- |
| Open, read, click, type, scroll, take a picture | `open`, `read`, `click`, `type`, `scroll`, `screenshot` |
| See what the page logged: errors, warnings, logs, files that failed to load | `console` |
| Show the page at a screen size | `resize` with `phone` (390 × 844), `tablet` (820 × 1180), `desktop` (1440 × 900), `fit`, or a width and height |

- You have the same sizes in the toolbar's **Screen size** menu. A red count
  next to it shows how many errors the page has logged.
- A chosen size is exact, like a window dragged to that size. A page too big
  for the panel is drawn smaller; clicks still land where the agent points.
- The console is cleared when a new page loads. It keeps the last 200 lines.
- A chosen size is not a full phone: there is no touch input and no phone
  browser bars. A page without a viewport tag looks narrower here than the
  980-pixel layout a real phone would give it.
- Gemini has no browser tool yet.

