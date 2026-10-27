# Pane tools

| Command | Opens |
| --- | --- |
| `/claude` · ⌘⇧1 | Claude Code, in the current or last folder |
| `/codex` · ⌘⇧2 | Codex, in the current or last folder |
| `/agent` · ⌘⇧N | The last agent, with its saved setup |
| `/editor` | Project files beside the chat |
| `/browser https://example.com` | The page in Pane's browser |
| `/research` | Existing research runs and metrics |

On Windows/Linux, use Ctrl instead of ⌘. The command palette also lists these tools.

For example, `/codex Build a timer` opens Codex with “Build a timer” as an **unsent draft**. Nothing runs until you send it.

Quick launch remembers each provider's observed model, effort, approval mode, and Codex sandbox. It uses the actual selected folder (including a worktree), then the most recent folder, then the app's starting folder. If a saved folder is gone, it asks you to choose one. Provider settings stay separate. Custom CLI flags and additional repository options remain in the full New Agent dialog.

The editor uses [CodeMirror](https://codemirror.net/examples/basic/). Open an existing text file under 1 MB, edit, and press ⌘S. Unsaved edits stay local. Switching files asks whether to save or discard; an external file change blocks a stale save. Binary files and paths outside the chosen folder are refused.

New or resumed local Claude/Codex processes receive the `pane_browser` MCP tool for Pane's own visible browser. This uses [Electron's browser API](https://www.electronjs.org/docs/latest/api/debugger). It supports open, status, read, screenshot, click, type, and scroll. The bar shows the page address, owning chat, and last action. Closing or covering the panel blocks further actions. One agent owns the browser at a time; another must explicitly open a page to take control. It does not mirror Chrome, ChatGPT, or other apps' separate browsers.

The helper also supports `openui-control browser help` when installed on PATH. The MCP tool is attached per process; no global agent config is overwritten.

Research viewing is read-only. `/research` opens the existing run viewer; its browser button opens the Research website. This does not launch training or create runs.
