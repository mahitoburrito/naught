import { createHash, randomUUID } from "crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { gunzipSync, inflateRawSync } from "zlib";

const VERSION = "2.1.3";
const MAX_ARCHIVE = 80 * 1024 * 1024;
const MAX_FILE = 80 * 1024 * 1024;
const hashes: Record<string, string> = {
  "darwin-arm64": "e0f0d8df05bf0118c48c6515214a96bf3a3f11dbd115f56c3c0b52251b3f71aa",
  "darwin-x64": "207557c0f708578375be9a286d13078cd709bfccae43d61d004913bb512b10aa",
  "linux-x64": "f929eb8e5b72a85543eeeefb2c38f34a68e0c530e70758a2905b78840c76602c",
  "linux-arm64": "a5c046965b590a8de2f8c8c16a0dbf9201d99600b0cafd604040232b603e4586",
  "win32-x64": "c0b79cffa6ce5dad5ed41ede86454f3325d13ccac33447a528cb59d65fbc3a21",
  "win32-arm64": "c8a00ff23ce54ca07c5749e40a72c0515150dfcc57f640832fb7eb5d55184675",
};
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export function syncthingRelease(platform: string = process.platform, arch: string = process.arch) {
  const hash = hashes[`${platform}-${arch}`];
  if (!hash) throw new Error("File sync is not available for this computer yet");
  const system = ({ darwin: "macos", win32: "windows", linux: "linux" } as Record<string, string>)[platform];
  const root = `syncthing-${system}-${arch === "x64" ? "amd64" : arch}-v${VERSION}`;
  const kind = platform === "linux" ? "tar.gz" : "zip";
  return { version: VERSION, hash, root, kind, binary: platform === "win32" ? "syncthing.exe" : "syncthing", url: `https://github.com/syncthing/syncthing/releases/download/v${VERSION}/${root}.${kind}` };
}

/** Extract two exact, pinned release entries into memory. Never expand archive
 * paths onto disk, call an installer shell, or execute an unverified download. */
export function extractSyncthingRelease(archive: Buffer, release: ReturnType<typeof syncthingRelease>) {
  if (archive.length > MAX_ARCHIVE || digest(archive) !== release.hash) throw new Error("File sync download failed its security check. Please try again.");
  const wanted = new Map([[`${release.root}/${release.binary}`, "binary"], [`${release.root}/LICENSE.txt`, "license"]]);
  const found: Record<string, Buffer> = {};
  if (release.kind === "zip") {
    let end = -1;
    for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 65557); offset--) if (archive.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
    if (end < 0) throw new Error("Invalid file sync archive");
    let offset = archive.readUInt32LE(end + 16);
    const count = archive.readUInt16LE(end + 10);
    if (count > 10000) throw new Error("Invalid file sync archive");
    for (let index = 0; index < count; index++) {
      if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) throw new Error("Invalid file sync archive");
      const nameLength = archive.readUInt16LE(offset + 28), extra = archive.readUInt16LE(offset + 30), comment = archive.readUInt16LE(offset + 32);
      const key = wanted.get(archive.toString("utf8", offset + 46, offset + 46 + nameLength));
      if (key) {
        const length = archive.readUInt32LE(offset + 20), size = archive.readUInt32LE(offset + 24), local = archive.readUInt32LE(offset + 42), method = archive.readUInt16LE(offset + 10);
        const mode = archive.readUInt32LE(offset + 38) >>> 16;
        if (found[key] || size > MAX_FILE || (mode & 0o170000) === 0o120000 || local + 30 > archive.length || archive.readUInt32LE(local) !== 0x04034b50) throw new Error("Invalid file sync entry");
        const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
        if (start + length > archive.length) throw new Error("Invalid file sync entry");
        const compressed = archive.subarray(start, start + length);
        const data = method === 0 ? Buffer.from(compressed) : method === 8 ? inflateRawSync(compressed, { maxOutputLength: MAX_FILE }) : null;
        if (!data || data.length !== size) throw new Error("Invalid file sync entry");
        found[key] = data;
      }
      offset += 46 + nameLength + extra + comment;
    }
  } else {
    const tar = gunzipSync(archive, { maxOutputLength: 256 * 1024 * 1024 });
    for (let offset = 0; offset + 512 <= tar.length;) {
      const name = tar.toString("utf8", offset, offset + 100).split("\0")[0];
      if (!name) break;
      const size = Number.parseInt(tar.toString("ascii", offset + 124, offset + 136).replace(/\0/g, "").trim(), 8);
      if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) throw new Error("Invalid file sync archive");
      const key = wanted.get(name);
      if (key) {
        if (found[key] || size > MAX_FILE || ![0, 48].includes(tar[offset + 156])) throw new Error("Invalid file sync entry");
        found[key] = Buffer.from(tar.subarray(offset + 512, offset + 512 + size));
      }
      offset += 512 + Math.ceil(size / 512) * 512;
    }
  }
  if (!found.binary?.length || !found.license?.length) throw new Error("File sync download is incomplete");
  return { binary: found.binary, license: found.license };
}

const installing = new Map<string, Promise<string>>();
export function ensureSyncthing(directory: string, onProgress?: () => void): Promise<string> {
  const release = syncthingRelease(), target = join(resolve(directory), release.root), path = join(target, release.binary);
  const cached = () => {
    try {
      if (lstatSync(target).isSymbolicLink() || lstatSync(path).isSymbolicLink()) return false;
      const record = JSON.parse(readFileSync(join(target, "verified.json"), "utf8"));
      return record.archive === release.hash && record.binary === digest(readFileSync(path));
    } catch { return false; }
  };
  if (cached()) return Promise.resolve(path);
  const pending = installing.get(target); if (pending) return pending;
  const install = async () => {
    onProgress?.();
    mkdirSync(directory, { recursive: true, mode: 0o700 }); chmodSync(directory, 0o700);
    const response = await fetch(release.url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok || !response.body) throw new Error("Could not download file sync. Check your connection and try again.");
    const parts: Buffer[] = []; let size = 0;
    for await (const chunk of response.body as any) { const part = Buffer.from(chunk); size += part.length; if (size > MAX_ARCHIVE) throw new Error("File sync download is too large"); parts.push(part); }
    const files = extractSyncthingRelease(Buffer.concat(parts), release);
    const temp = target + "." + randomUUID(); mkdirSync(temp, { mode: 0o700 });
    try {
      writeFileSync(join(temp, release.binary), files.binary, { mode: 0o700, flag: "wx" });
      writeFileSync(join(temp, "LICENSE.txt"), files.license, { mode: 0o600, flag: "wx" });
      writeFileSync(join(temp, "verified.json"), JSON.stringify({ archive: release.hash, binary: digest(files.binary) }), { mode: 0o600, flag: "wx" });
      if (existsSync(target)) rmSync(target, { recursive: true });
      renameSync(temp, target);
    } finally { if (existsSync(temp)) rmSync(temp, { recursive: true }); }
    return path;
  };
  const result = install().finally(() => installing.delete(target)); installing.set(target, result); return result;
}
