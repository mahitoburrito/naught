# Focus appearance

Use the user's Codex and Claude chat screenshots from 2026-10-26 as the visual reference. Keep this a quiet conversation view: a centered reading column, regular sans-serif text, muted expandable work details, and a compact composer with controls below the draft.

- Focus uses locally bundled Inter: 15px body text, 400 weight, 1.65 line height. UI headings use 500 weight; semantic bold inside answers remains available.
- Keep the existing light/dark colors, blue user bubbles, model picker, permission controls, and chat layout. Avoid adding decorative cards or extra branding.
- Scope appearance changes to `.focus-glass-stage`. Canvas keeps its system font, layout, and role as the startup view.
- The Dock icon is three overlapping, hollow, sharp-cornered squares. Its rounded outer tile is the macOS app shape. `resources/pane-mark.svg` is the source; regenerate app assets with `scripts/generate-pane-icons.cjs`.
- The Probe triangle logo stays inside the app and in its favicon. Never copy the Dock mark into those locations.

## Chat history

On desktop, an open Focus sidebar sits beside the chat and stays open while switching chats. Narrow windows use a dismissible overlay.

Follow the Codex/Claude sidebar references supplied on 2026-10-26: single-line titles, regular 13px text, a quiet selected row, small activity indicators, and actions under an ellipsis. Keep New chat and Search easy to reach.

- Default to Pinned and Recents. Offer project grouping in the list options. Include offline chats; Canvas status filters must not hide history.
- Pins are saved favorites, separate from the open Focus panes. A Focus row switches chats; Open beside and Open together explicitly create multiple panes. Canvas row clicks keep the map and open its chat preview.
- Sort by recent activity and retain that time across restarts. Blue dots mean an unseen completion event; working and needs-input indicators have their own meaning. Completion dots use the existing completion-event feed.
- Titles aim for 3–7 words, at most 8 words/64 characters, in sentence case with proper names preserved. Prefer action + subject: “Fix Stripe checkout spinner”, “Review Probe launch voice-over”, “Read sample chat”.
- Show a local title immediately. Use the existing configured title provider to refine it; local fallback uses a coherent task phrase, never shuffled keywords. Keep the first task in bounded history. Late results and short follow-ups must not overwrite the task or a manual title.
- A user rename is saved to the session, including when they choose the same words as its automatic title. Bulk title refresh only touches automatic names.

## Questions and command choices

Use one modal question form for Claude and Codex, opened by **Answer question** or a slash command. Keep the full warning and option descriptions. Options are radio cards or checkboxes; clicking them only changes the local draft. **Submit** (or Cmd/Ctrl+Enter) sends the answer. Show the custom answer field immediately when the native prompt supports one. Plain chat drafts and unknown screens must not become generic answer fields.

Claude's `Other` field supports typed answers alongside checkboxes; its separate native Submit row and final review are verified before acceptance. Codex's `None of the above` uses its notes editor, with native question progress. Every action checks the live screen version and verifies navigation, text entry, and the target prompt. Changed warnings stop submission. Completed questions return to chat; raw terminal controls are under Advanced.

Validation: `npm --prefix client run test:chat`, `node --test scripts/test-agent-command-view.mjs scripts/test-agent-chat-control.mjs scripts/test-agent-menu.mjs`, and `ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/test-agent-question-answer.cjs`. The latter runs with temporary state and a simulated CLI; the installed Claude 2.1.311 adapter was also checked using sample single-choice, multi-choice, custom-text, and review prompts with no file/shell tools enabled. Codex form behavior follows the official request_user_input snapshots and is covered by isolated route checks. Unsupported terminal-only screens remain available through Advanced; this is not a claim of complete native feature parity.
