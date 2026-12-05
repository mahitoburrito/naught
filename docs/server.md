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

```sh
node bin/pane-server.cjs connect me@my-server
```

Pane from the server opens in your browser at `http://localhost:7968`. Leave
the command running. After the laptop wakes it reconnects by itself. Ctrl+C
only disconnects you; the agents keep going.

Your laptop's own Pane app is separate and keeps its own chats on port 6968.

## What happens when

| You do this | The agents |
| --- | --- |
| Close the laptop, lose Wi-Fi, press Ctrl+C on `connect` | Keep working |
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

## Limits today

- The server's chats open in a browser tab, not inside the Mac app's window.
- Not yet run on a real remote server: `npm run test:server` checks the two
  commands on one machine with a stand-in for `ssh`.
- Gemini does not reopen its conversation after a server restart. It shows
  **Start again**.
