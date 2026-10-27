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
