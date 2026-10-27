# Focus appearance

Use the user's Codex and Claude chat screenshots from 2026-10-26 as the visual reference. Keep this a quiet conversation view: a centered reading column, regular sans-serif text, muted expandable work details, and a compact composer with controls below the draft.

- Chat uses locally bundled Inter: 14px body and input text, 400 weight, 1.65 line height. Question prompts and typed answers share that scale; option labels are 14px; Focus sidebar rows are 12.5px, controls 13px and metadata 12px. UI headings use 500 weight; semantic bold inside answers remains available.
- Keep the existing light/dark colors, blue user bubbles, model picker, permission controls, and chat layout. Avoid adding decorative cards or extra branding.
- Scope reading type to `.chat-conversation` and Focus navigation. Canvas nodes keep their system font, layout, and role as the startup view.
- The Dock icon is three overlapping, hollow, sharp-cornered squares. Its rounded outer tile is the macOS app shape. `resources/pane-mark.svg` is the source; regenerate app assets with `scripts/generate-pane-icons.cjs`.
- The exact Probe triangle SVG replaces typed branding in the sidebar and top bar. `client/public/probe-logo.svg` is copied unchanged from the local product/launch asset `probe-logo-official.svg` (SHA-256 starts `9b09b17640aa75`). Display it at 24×20px with 50% opacity; the Dock mark stays separate. In Focus it sits in the top-left window bar, clear of macOS window buttons, and remains there when the chat list is hidden. Sidebar options sit beside the Chats heading; the logo is never repeated in the list.

## Chat history

On desktop, an open Focus sidebar sits beside the chat and stays open while switching chats. Narrow windows use a dismissible overlay.

Follow the Codex/Claude sidebar references supplied on 2026-10-26: single-line titles, regular 12.5px sidebar text, a quiet selected row, small activity indicators, and actions under an ellipsis. Keep New chat and Search easy to reach.

- Default to Pinned and Recents. Offer project grouping in the list options. Include offline chats; Canvas status filters must not hide history.
- Pins are saved favorites that also open in Focus. A new pin adds a pane without leaving Canvas; entering Focus restores pinned chats. Unpinning leaves the current pane open, and closing a pane does not delete its chat or pin. A Focus row selects or adds a pane without replacing the others. Canvas row clicks keep the map and open its chat preview.
- Sort by recent activity and retain that time across restarts. Blue dots mean an unseen completion event; working and needs-input indicators have their own meaning. Completion dots use the existing completion-event feed.
- Titles aim for 3–7 words, at most 8 words/64 characters, in sentence case with proper names preserved. Prefer action + subject: “Fix Stripe checkout spinner”, “Review Probe launch voice-over”, “Read sample chat”.
- Show a local title immediately. Use the existing configured title provider to refine it; local fallback uses a coherent task phrase, never shuffled keywords. Keep the first task in bounded history. Late results and short follow-ups must not overwrite the task or a manual title.
- A user rename is saved to the session, including when they choose the same words as its automatic title. Bulk title refresh only touches automatic names.

## Questions and command choices

Use one inline question panel for Claude and Codex, attached to the bottom of its conversation. Attention prompts open there automatically; sign-in stays explicit. A slash command uses the same panel. Never dim or lock the rest of the workspace for an agent question. Keep the full warning and option descriptions. Options are compact radio rows or checkboxes; clicking them only changes the local draft. **Submit** (or Cmd/Ctrl+Enter) sends the answer. Show the custom answer field immediately when the native prompt supports one. Plain chat drafts and unknown screens must not become generic answer fields.

Claude's `Other` field supports typed answers alongside checkboxes; its separate native Submit row and final review are verified before acceptance. Codex's `None of the above` uses its notes editor, with native question progress. Every action checks the live screen version and verifies navigation, text entry, and the target prompt. Changed warnings stop submission. Completed questions return to chat; raw terminal controls are under Advanced.

Validation: `npm --prefix client run test:chat`, `node --test scripts/test-agent-command-view.mjs scripts/test-agent-chat-control.mjs scripts/test-agent-menu.mjs`, and `ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/test-agent-question-answer.cjs`. The latter runs with temporary state and a simulated CLI; the installed Claude 2.1.311 adapter was also checked using sample single-choice, multi-choice, custom-text, and review prompts with no file/shell tools enabled. Codex form behavior follows the official request_user_input snapshots and is covered by isolated route checks. Unsupported terminal-only screens remain available through Advanced; this is not a claim of complete native feature parity.

## Reference-backed chat shell (2026-10-26)

The user's Codex/Claude screenshots are the visual baseline. These open-source implementations were read as behavioral references, without copying vendor source or swapping out Pane's live agent transport:

- [LibreChat navigation](https://www.librechat.ai/docs/features/navigation): steady desktop navigation, pinned conversations, a single recent list, project grouping and actions under an ellipsis.
- [Open WebUI ChatItem source](https://github.com/open-webui/open-webui/blob/main/src/lib/components/layout/Sidebar/ChatItem.svelte): title-first rows, subtle selection, hover/focus actions, stable chat IDs beneath presentation, double-click rename, small unread indicators.
- [assistant-ui thread list](https://www.assistant-ui.com/elements/thread-list) and [question flow](https://www.assistant-ui.com/elements/question-flow): questions belong to their conversation, compact options, clear progress, and asynchronous submission that preserves input on failure.

Focus's sidebar starts open on desktop and remembers closing it. Its scroll, search, pins, status dots and title edits remain in place while switching chats. IDs can be searched or copied from the row menu; never use them as visible chat titles. Each pane shows its own title; the left rail returns to Canvas. Canvas remains the startup view.

The question panel replaces only that chat's composer temporarily; the composer stays mounted so drafts and attached files survive. Clicking a choice only selects it. Submit sends it. Hiding a panel does not answer or cancel it, and polling must not reopen a hidden question. Advanced still reveals unusual native screens on demand. Question fields never steal focus from another pane. Resize observation keeps the latest reply visible when the panel opens, while respecting a user who has scrolled up.

`client/tests/chat-shell-preview.html?question` is an isolated synthetic preview; `?dark` checks dark appearance. It does not send to any real agent. Live behavior remains covered by the versioned question adapter tests.

Routine message delivery is silent: sending/accepted bubbles have no status caption. Keep the message visible while history catches up. Failed and unconfirmed sends still show their existing recovery state; do not change acknowledgement, retry or reconciliation logic to hide a label.

View controls use named destinations: a light outlined chat icon with **Focus**, and a grid icon with **Canvas**. The chat-list toggle is an outlined sidebar with **Show chats** / **Hide chats** tooltips and Cmd/Ctrl+B. Keep these separate from agent avatars and the Dock icon.

Messages use one shared text scale in Focus and Canvas previews. User bubbles share 12×16px padding, 18px corners and a 70% maximum width (90% in narrow panes); short messages size to their content. Keep only the first conversation date, no repeated time separators or work-step timestamps. Show “Worked for…” whenever the agent supplies a duration, even for a plain reply. Its single fine divider sits directly above the answer; actual work, running and stopped states remain available. Never invent a duration for old history.

The slim left conversation rail uses one mark per turn, with the current turn darker. Clicking jumps to that turn; Up/Down and Home/End work from a focused mark. It follows scrolling and content resizing, stays above the composer, and never pulls a reader back to new output after they jump into history. The chat list remains a separate control.

Keep Focus navigation visually quiet: neutral near-white sidebar, soft selected rows, muted small branding and a light work divider. Preserve readable message text, the blue bubble family and the existing 14px scale.

## Shared app frame (latest screenshots)

A 48px left rail stays visible in Canvas and Focus. Its buttons open Canvas, Chats, Search, Browser, Activity, Model training and People. Each opens the existing feature; no decorative destinations. Search opens the chat list and focuses its input. The list opens beside the rail, with the existing pins, recents, titles and row menus. Cmd/Ctrl+B still toggles it; returning to Canvas preserves open Focus chats and drafts.

Canvas keeps its floating top controls and remains the startup view. Focus has no workspace banner, layout dropdown, repeated chat count, or inset outer frame: panels fill the full height, each with a quiet 38px title row. Keep the Probe logo and native window controls at the left; the first pane makes room when the sidebar is hidden. Focus uses #0b0b0b content, #111 navigation, and a #202020 composer in dark mode. Light appearance keeps white content and soft gray navigation. Body text remains 14px.

The rail has an Add chats (+) button and an Arrange chats icon. Arrange offers icon buttons for tiles, columns and rows, plus Open pinned chats. Adding opens a chooser with current panes already selected and no delete action. There is no three-chat cap. Tiles fit four chats as 2×2 and five as 3+2 when wide enough; narrower widths reduce the columns, with scrolling rather than unreadable text. Columns keep a 300px minimum and scroll horizontally; rows keep a 320px minimum and scroll vertically. Changing the layout keeps chats mounted, preserving drafts, scroll state and tool cards. Pinning or applying the chooser uses tiles so new panes remain easy to find.
