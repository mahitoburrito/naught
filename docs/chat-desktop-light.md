# Desktop chat and shared appearance

Chat has a rounded composer, grouped tool cards, and saved drafts. Light mode covers chat, tools, code, Terminal, and the app shell. Example: **Used 3 tools → Run command → Output**.

Images can be picked, pasted, or dropped into a draft. Up to eight PNG, JPG, GIF, or WebP files, 20 MB each. Uploads never type into Terminal. Send gives the agent the saved local image paths so it can read the images. The transcript keeps the previews. This does not change the CLI's model or vision support.

The bell records finished replies only, with **Done only / Off** in its panel. A quiet terminal alone is not enough: Codex and Claude also need a finished transcript. Ready uses green.

Select chats, then **Open together** or **Delete**. **All** selects the whole list. Delete shows the names and offers ten seconds to undo. Failed deletes keep their rows. Undo restores the saved panes without reloading. Header, context-menu, and canvas keyboard deletion share this flow.

Focus supports columns or a grid, **Open all**, and a Chat / Terminal / Both switch for each pane. **Cmd/Ctrl+J** switches the active pane. Chat stays mounted, keeping drafts and open tools. There is no silent 16-chat limit. Unchanged transcripts use ETags to avoid repeatedly reading and sending large logs.

The browser keeps typed addresses, follows redirects and history, reports failed loads, and offers Retry. It stays out of the way of delete and notification panels. Chat links open when clicked, so partial streamed links do not open the wrong page.

Checks: `npm run test:chat` (34 tests), `npm run test:browser`, `npm run test:chat-api`, `npm --prefix client run build`, `node scripts/test-packaged-chat.cjs`, and macOS signature verification. Browser tests use an isolated Electron window; API tests use a fake PTY. No prompts were sent to live agents. Chrome checks covered image picking, notification settings, selection, the delete review, grid, and separate pane switches. Earlier chat checks also covered dark and narrow layouts.

Direct ChatGPT inspection was blocked by the computer tool for `com.openai.codex`. This is a desktop-inspired layout, not a verified pixel match. Public reference: https://openai.com/index/introducing-the-codex-app/ .

Older history is still limited by the existing transcript window. External pages and explicit terminal ANSI colors control their own appearance. Images live in session-scoped temporary storage; if the OS clears one, reattach it.

The local app is staged at `release/mac-arm64/OpenUI.app`, with ad-hoc signing. It has not replaced the running app. Installing and restarting will stop active sessions.
