import { randomUUID } from "crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { join, resolve } from "path";

export type FixedMultiplayerLink = {
  version: 1;
  hostname: string;
  enabled: boolean;
  credentials: { AccountTag: string; TunnelID: string; TunnelSecret: string };
};
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function fixedLinkHostname(value: unknown): string {
  if (typeof value !== "string" || value.length > 253 || value !== value.toLowerCase() || !value.includes(".") || !value.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) || /^\d+(?:\.\d+){3}$/.test(value) || value.endsWith(".localhost") || value.endsWith(".local")) throw new Error("Use a public hostname, such as openui.prbe.ai");
  return value;
}
export function fixedLinkConfig(input: any): FixedMultiplayerLink {
  const credentials = input?.credentials;
  if (input?.version !== 1 || typeof input.enabled !== "boolean" || !credentials || !/^[a-f0-9]{32}$/.test(credentials.AccountTag) || !UUID.test(credentials.TunnelID) || typeof credentials.TunnelSecret !== "string" || Buffer.from(credentials.TunnelSecret, "base64").length !== 32 || Buffer.from(credentials.TunnelSecret, "base64").toString("base64") !== credentials.TunnelSecret) throw new Error("The saved remote link is invalid");
  return { version: 1, hostname: fixedLinkHostname(input.hostname), enabled: input.enabled, credentials: { AccountTag: credentials.AccountTag, TunnelID: credentials.TunnelID, TunnelSecret: credentials.TunnelSecret } };
}
export function readFixedLink(directory: string): FixedMultiplayerLink | undefined {
  const path = join(directory, "remote-link.json");
  let stat; try { stat = lstatSync(path); } catch (error: any) { if (error.code === "ENOENT") return; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192 || process.platform !== "win32" && (stat.mode & 0o077)) throw new Error("The saved remote link must be a private local file");
  try { return fixedLinkConfig(JSON.parse(readFileSync(path, "utf8"))); }
  catch { throw new Error("The saved remote link is invalid"); }
}
export function writePrivateLinkFile(directory: string, name: string, value: unknown) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw new Error("Use a private OpenUI directory");
  chmodSync(directory, 0o700);
  const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
  try { writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" }); renameSync(temporary, join(directory, name)); }
  finally { try { unlinkSync(temporary); } catch {} }
}
/** Native setup only. No HTTP route accepts tunnel credentials or file paths. */
export function saveFixedLink(directory: string, input: unknown) {
  const config = fixedLinkConfig(input); writePrivateLinkFile(directory, "remote-link.json", config); return config;
}
export function fixedLinkRuntime(directory: string, config: FixedMultiplayerLink, port: number) {
  directory = resolve(directory);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("The OpenUI gateway has not started");
  const credentialsPath = join(directory, "remote-link-credentials.json");
  writePrivateLinkFile(directory, "remote-link-credentials.json", config.credentials);
  // This route is generated locally. A browser cannot select a service, port,
  // shell or filesystem. Other hostnames hit the catch-all denial.
  writePrivateLinkFile(directory, "remote-link-runtime.json", {
    tunnel: config.credentials.TunnelID, "credentials-file": credentialsPath,
    ingress: [{ hostname: config.hostname, service: `http://127.0.0.1:${port}` }, { service: "http_status:404" }],
  });
  return join(directory, "remote-link-runtime.json");
}
