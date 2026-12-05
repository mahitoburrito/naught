# Agents that keep working when your laptop is closed

Run Pane on a computer that stays on. The agents live there. Your laptop only
looks in, so closing it stops nothing.

Example: start a long Claude task from the couch, close the laptop, open it
the next morning and read the finished work in the same chat.

## Set up the server, once

Any always-on Linux or Mac machine you can `ssh` into works, such as a small
cloud server or a Mac mini.

```sh
git clone https://github.com/mahitoburrito/openui-desktop.git && cd openui-desktop
npm install && npm run build
node bin/pane-server.cjs serve
```

Install and sign in to each agent **on the server itself** (`claude`, `codex`,
`gemini`). Do not copy a login over from your laptop: a copied Claude login
stops working when the laptop refreshes its own.

To keep Pane running after you log out and after a reboot:

```sh
node bin/pane-server.cjs service > ~/.config/systemd/user/pane-server.service
systemctl --user daemon-reload && systemctl --user enable --now pane-server
loginctl enable-linger "$USER"
```

## Connect from your laptop

In the Pane app, choose **File → Connect to a Server…**, type the server the
way you type it after `ssh` (such as `me@my-server`) and press **Connect**.
Pane from the server opens in its own window, titled **Pane on me@my-server**.
The app remembers the server for next time.

Example: close the laptop with that window open. Open it later: the window
says **Connection lost**, then shows your chats again by itself.

Closing the window only disconnects you; the agents keep going. `ssh` to that
server must already work in Terminal without typing a password, because the
app has nowhere to ask for one.

Without the app, the same link from a terminal:

```sh
node bin/pane-server.cjs connect me@my-server
```

That opens Pane from the server in your browser at `http://localhost:7968`.
Leave the command running. Ctrl+C only disconnects you.

Your laptop's own Pane is separate and keeps its own chats on port 6968.

## What happens when

| You do this | The agents |
| --- | --- |
| Close the laptop, lose Wi-Fi, close the server's window, press Ctrl+C on `connect` | Keep working |
| Restart the server, or it crashes | Claude and Codex chats that were running start again in the same conversation |
| Stop an agent yourself | It stays stopped until you press **Resume chat** |

## Safety

- Pane on the server listens only on the server itself (`127.0.0.1`) and
  refuses any request that names another host. No port is opened to the
  internet and there is no new password to manage.
- The only way in is SSH, with the keys you already use. Anyone who can SSH in
  as you can use your agents, exactly as they could use your shell.
- The agents run with the server's files and logins, not your laptop's. Clone
  the projects you want them to work on onto the server.
- In the app, the server's window is an ordinary web page. It has no bridge to
  the app (`window.electronAPI` does not exist there), no Node, and its own
  cookie jar, so the laptop's sign-in is never sent to the server. It can only
  show the one forwarded address; other links open in your normal browser.
  The server's page is never loaded into the app's main window.
- The server you type is checked the same way in the app and in `connect`,
  and is handed to `ssh` as one argument, never through a shell.

## Limits today

- The server's chats open in their own window, not next to the laptop's
  chats in the main window. One server window at a time.
- Menu shortcuts such as ⌘N still act on the laptop's own Pane, even while
  the server's window is in front. Use the buttons in the server's window.
- The app cannot ask for an ssh password or a new host key. Run
  `ssh me@my-server` once in Terminal first.
- Not yet run on a real remote server: `npm run test:server` checks the two
  commands and the app's window on one machine with a stand-in for `ssh`.
  The menu item itself was not clicked in a running app.
- Gemini does not reopen its conversation after a server restart. It shows
  **Start again**.
