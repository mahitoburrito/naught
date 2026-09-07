"use strict";
const http = require("node:http");
const net = require("node:net");
const dns = require("node:dns/promises");

// HTTPS CONNECT only, to named AI/auth/code/package endpoints. Never host/LAN IPs.
const allowed = ["api.anthropic.com", "claude.ai", "platform.claude.com", "console.anthropic.com", "api.openai.com", "auth.openai.com", "chatgpt.com", "github.com", "api.github.com", "codeload.github.com", "raw.githubusercontent.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "statsig.anthropic.com"];
function publicIPv4(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 0 && c === 2))) || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0 && c === 113));
}
function target(authority) {
  const match = /^([a-z0-9.-]+):443$/i.exec(authority || "");
  const host = match?.[1].toLowerCase();
  return host && allowed.includes(host) ? host : null;
}
function start() {
  let connections = 0;
  const server = http.createServer((_req, res) => { res.writeHead(403); res.end("HTTPS endpoints only"); });
  server.on("connect", async (req, socket, head) => {
    const host = target(req.url);
    if (!host || connections >= 128 || head.length) { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
    connections++;
    socket.on("error", () => {});
    socket.once("close", () => connections--);
    socket.setTimeout(120000, () => socket.destroy());
    let upstream;
    try {
      const addresses = await dns.resolve4(host);
      if (!addresses.length || addresses.some(ip => !publicIPv4(ip))) throw new Error("Private endpoint");
      if (socket.destroyed) return;
      // Connect to the checked address, never re-resolve at connect time.
      upstream = net.connect({ host: addresses[0], port: 443 });
      upstream.setTimeout(120000, () => upstream.destroy());
      upstream.on("error", () => socket.destroy());
      socket.once("close", () => upstream.destroy());
      upstream.once("connect", () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        socket.pipe(upstream); upstream.pipe(socket);
      });
    } catch { upstream?.destroy(); socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); }
  });
  server.listen(8080, "0.0.0.0");
  return server;
}
module.exports = { publicIPv4, target, start };
if (require.main === module) start();
