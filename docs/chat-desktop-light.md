# Desktop chat and shared appearance

The chat uses a quiet reading column, rounded composer, and grouped tool activity. Open an activity row, open a tool, and switch between Input and Output. Tabs, copy, result links, keyboard focus, and a narrow layout are supported.

Appearance defaults to the system and can be changed in Focus → Appearance. Light mode covers the workspace, chat, tool details, markdown, browser chrome, diff, terminal, and chart labels. Dark preferences are kept for switching back. External websites and colors printed explicitly by terminal programs remain controlled by those programs.

Reliability changes:
- Retry closed sockets with a capped delay; stop timers and requests when a chat closes.
- Keep history on failed refreshes and keep drafts and pending sends per session.
- Correlate acknowledgments, prevent simultaneous submissions, and never automatically resend an uncertain message.
- Reconcile repeated prompts one at a time, without matching older identical messages.
- Respect text composition and avoid silent truncation on send.
- Follow new output only while at the bottom; inspecting tools or scrolling up preserves position.
- Use stable transcript IDs, preserve narration order, show interrupted tool calls and structured errors, and mark truncated output.

Validation: `npm run test:chat` (19 tests), `npm --prefix client run build`, and `node scripts/smoke-openui-features.mjs`. The packaged Electron server also booted in an isolated folder and served the current chat assets. The actual components were also checked in Chrome in light, dark, and 390px layouts, and the full app was checked against the existing local server without sending agent prompts.

The installed ChatGPT app could not be inspected: the computer tool blocks `com.openai.codex`. This is a desktop-inspired implementation, not a verified pixel match. Public reference: https://openai.com/index/introducing-the-codex-app/ .

The existing transcript window still limits how much older history is shown. The staged local macOS build uses ad-hoc signing; it is not a notarized public release. Replacing the running application requires closing its active sessions first.
