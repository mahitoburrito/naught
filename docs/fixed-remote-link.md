# One address for OpenUI

Set it up once. Keep the same bookmark after OpenUI restarts.
Example: you and Mahit both keep using `openui.prbe.ai`.

On the host, from this checkout:

```sh
node bin/openui-remote-link.cjs setup openui.prbe.ai
```

Cloudflare asks you to sign in once and choose the domain you own.
The command creates a tunnel and connects the hostname. It never replaces an
existing DNS record. Failed setup keeps its saved work so the same command can retry.
The installed app also includes `Contents/Resources/bin/openui-remote-link`.

OpenUI notices the saved setup without a restart. Its phone QR and invites use
the fixed address. A dropped connector retries. Closing OpenUI keeps the setup;
**Close join link** turns it off until you choose **Open join link** again.

The host computer must stay awake. This connects your computers; it does not
move their agents into the cloud. Chats and chosen files still use their existing
account permissions. Large connected folders use the existing file-sync path.

The helper saves its tunnel key in a private local file. OpenUI generates the
route to its own account service using that service's actual port. No web request
can choose another local port, path or service. Other hostnames get a 404.
The key is never placed in a link, command argument or account response.

Use `--directory PATH` for a separate gateway profile. Use `inspect` to see the
saved address and whether it is enabled, without displaying its key.

`npm run test:multiplayer:fixed-link` checks setup retry, restart, connector recovery,
account/hostname checks, private config, and an explicit stop. The Cloudflare CLI
also validates the generated route. Cloudflare operations in setup tests are
scripted; the real domain still needs an operator's Cloudflare sign-in.

[Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/) is available on all
plans. [Named tunnel credentials](https://developers.cloudflare.com/tunnel/advanced/local-management/tunnel-permissions/)
let the connector run without keeping the account-wide setup certificate in it.

Probe context: [Richard's installer-domain PR](https://github.com/prbe-ai/prbe-backend/pull/311)
describes a Cloudflare custom hostname, with deployment still unchecked in that
record. DNS lookup confirms `prbe.ai` uses Cloudflare. That does not grant this
Mac permission to change the domain; no real DNS record was changed in this phase.
