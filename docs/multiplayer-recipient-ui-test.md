# Recipient UI test

Tested the latest built frontend on September 7, 2026, in a separate disposable Electron window. The fixture used test Ash, Mahit, and outsider accounts and one real native Codex session. No real user session was shared.

Passed through the visible UI:

- Mahit signed in and saw the saved session alert and unread inbox count.
- The compact **Shared with you** inbox showed one clickable row, sender, short note, and unread dot in a plain system font.
- Opening that row opened the existing white `SessionChat`, showing the host/recipient conversation. There was no raw terminal or permission picker.
- Mahit prompted “Do not use tools. Reply with exactly OPENUI_UI_MAHIT_OK.” The real Codex reply was `OPENUI_UI_MAHIT_OK`.
- Reloading and reopening preserved all eight conversation messages and Mahit's unsent draft.
- Changing Mahit's text size from 14 to 20 visibly enlarged his chat. Ash's setting remained 14.
- Signing out and into Ash showed an empty composer, without Mahit's draft. An Ash draft stayed separate; signing back into Mahit restored only Mahit's draft.
- The small host chat share button opened a compact panel with one recipient selector and one Share action, without separate view/prompt choices. Sharing itself was exercised by the live fixture agent.
- The outsider saw zero sessions and an empty inbox.
- While Mahit's conversation was open, owner revocation removed its pane, composer, canvas card, and inbox row. The session count became zero, leaving no UI action to prompt that chat.

The test found one cosmetic issue: an account with zero sessions could show the empty Shared region underneath **No agents yet**. The fix centers the empty private space and lets area navigation choose the initial view. A follow-up visible UI check passed both fresh outsider sign-in and **Shared → My canvas**, with no overlapping empty text.

Limits: this test used localhost and a read-only native Codex fixture, not two physical computers. It did not exercise image uploads, remote network recovery, or Docker agent setup through the UI. Separate backend/privacy tests cover server access enforcement. The recipient UI test does not claim a file sandbox around the native agent's existing access.

The disposable QA window was closed normally after revocation checks. The live fixture owner was then told to finish its automated revoke assertions and cleanup. The installed main OpenUI app was not touched.
