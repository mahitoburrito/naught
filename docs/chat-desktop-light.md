# Desktop chat and shared appearance

Chat has a rounded composer, grouped tool cards, and saved drafts. Light mode covers chat, tools, code, Terminal, and the app shell. Example: **Used 3 tools → Run command → Output**.

Focus uses one compact toolbar, without the top-left name badge or appearance palette. The Chat / Terminal / Both buttons share one clean frame; Both uses a single divided-window icon. Pane headers appear only when several chats are open. Sessions is a stable click toggle in the top bar: moving the pointer away keeps it open, while Escape, an outside click, or choosing a chat closes it. Startup metadata cards are hidden; actual startup questions still appear.

The composer starts at one line and grows with the draft. Image thumbnails show the full image. Click an image in a draft or sent message for a large preview; Escape closes only the preview. Example: **screenshot → click → full picture**.

Images can be picked, pasted, or dropped into a draft. Up to eight PNG, JPG, GIF, or WebP files, 20 MB each. Uploads never type into Terminal. Send gives the agent the saved local image paths so it can read the images. The transcript keeps the previews. This does not change the CLI's model or vision support.

The bell records finished replies only, with **Done only / Off** in its panel. A quiet terminal alone is not enough: Codex and Claude also need a finished transcript. Ready uses green.

Select chats, then **Open together** or **Delete**. **All** selects the whole list. Delete shows the names and offers ten seconds to undo. Failed deletes keep their rows. Undo restores the saved panes without reloading. Header, context-menu, and canvas keyboard deletion share this flow.

Focus supports columns or a grid, **Select → All → Open together**, and a Chat / Terminal / Both switch for each pane. **Cmd/Ctrl+J** switches the active pane. Chat stays mounted, keeping drafts and open tools. There is no silent 16-chat limit. Unchanged transcripts use ETags to avoid repeatedly reading and sending large logs.

The browser keeps typed addresses, follows redirects and history, reports failed loads, and offers Retry. It stays out of the way of delete and notification panels. Chat links open when clicked, so partial streamed links do not open the wrong page.

Checks: `npm run test:chat` (37 tests), `npm run test:browser`, `npm run test:chat-api`, `npm --prefix client run build`, `node scripts/test-packaged-chat.cjs`, and macOS signature verification. Browser tests use an isolated Electron window; API tests use a fake PTY. No prompts were sent to live agents. Chrome checks covered image picking, notification settings, selection, the delete review, grid, and separate pane switches. Earlier chat checks also covered dark and narrow layouts.

Direct ChatGPT inspection was blocked by the computer tool for `com.openai.codex`. This is a desktop-inspired layout, not a verified pixel match. Public reference: https://openai.com/index/introducing-the-codex-app/ .

Older history is still limited by the existing transcript window. External pages and explicit terminal ANSI colors control their own appearance. Images live in session-scoped temporary storage; if the OS clears one, reattach it.

The local app is installed at `/Applications/OpenUI.app`, with ad-hoc signing. A build copy remains at `release/mac-arm64/OpenUI.app`. Ash approved the restart on September 6; both saved chats were preserved.

The September 6 chat cleanup passed 29 client tests and 8 transcript tests, client TypeScript/build checks, the isolated packaged-app check, and macOS signature verification. Visual checks covered the single-chat empty state, chat picker, wide-image preview and Escape, plus narrow panes in light mode. The update was installed and restarted on September 6 at 20:48 PDT. Live asset checks and macOS signature verification passed; both saved chat IDs were preserved. Running jobs stopped during the restart. The previous app and saved-state backups are in `/Users/ashwaryeyadav/Library/Application Support/OpenUI-local-updates/20260906-204756-chat-cleanup`. The installer job was removed after verification.

The next focus cleanup uses a near-black `#101010` chat and `#1c1c1c` raised surfaces. The toolbar stays inside its own 48px row, pane widths can shrink, and split rows no longer impose a height larger than their window. Light mode keeps its existing colors. Validation: 31 client tests, client TypeScript and production build, visual checks of single-chat and two-chat layouts plus Sessions selection, the isolated packaged-app asset check, and macOS signature verification. The updated app is staged at `release/mac-arm64/OpenUI.app`; the installed app has not been restarted because that stops running jobs.
