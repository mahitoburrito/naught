# Continue on your phone

Open **People & tools → Open on phone**, scan the code, and sign in as yourself.
Your live local chats appear automatically. Sharing with someone is still a separate choice.

Example: start a chat on your Mac, then reply to that same chat from your phone.

The desktop keeps its existing cards and chat. The phone uses the same chat component,
fills its small screen, and keeps the open chat after a reload. A quiet account connection
does not close your desktop chat or erase an unsent message.

Keep the computer running the agent awake. Without a configured fixed address, the
host opens a temporary Cloudflare test link. That link can change after restart and
has no uptime guarantee. [Set up a fixed address](fixed-remote-link.md) once to keep
the same link. A real Probe address still needs the domain owner's Cloudflare sign-in.

## Privacy and routing

- Native OpenUI registers only each chat's opaque ID, title, agent type and connection
  state under the signed-in account. This creates no peer grant or notification.
- Reading and prompting use the existing account-bound source connection. No phone
  endpoint accepts a filesystem path, terminal PID or process command.
- The QR encodes the address only. It carries no password or login token.
- Session addresses survive reloads; one-use invite, setup and pairing values are
  removed from the address. Every read still checks the signed-in account's access.
- Codex and Claude can use private device continuity. Moving an original Claude
  chat into protected shared execution remains unsupported.
- The workspace host still runs the gateway and can inspect its own server. This
  adds account privacy, not encryption against that host.

## Validation

`npm run test:multiplayer:phone` opens a real original Codex PTY and a separate
unprivileged phone-sized browser through a temporary public HTTPS tunnel. It checks
private automatic discovery, a phone reply reaching the original agent, reload,
peer denial and the absence of raw file access. It uses random disposable logins
and scripted local model replies. It does not test a physical iPhone or Mahit's Mac.

`npm run test:multiplayer:share-desktop` covers both directions of original chat
sharing, cancellation, protected project choice and continuation on the recipient's
computer. Both desktop instances run on the test Mac.

Cloudflare's temporary-link limits: <https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/>.
