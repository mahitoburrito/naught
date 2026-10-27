import { promises as fs } from "node:fs";
import { resolve, relative, isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { Hono } from "hono";

const MAX_BYTES = 1_000_000;
const ignored = new Set([".git", "node_modules", ".next", "dist", "build", ".venv", "venv", "__pycache__"]);
const revision = (content: Buffer | string) => createHash("sha256").update(content).digest("hex");
export async function workspacePath(root: string, path = "") {
  if (!root || !isAbsolute(root) || path.includes("\0")) throw new Error("Choose a project folder.");
  const base = await fs.realpath(root);
  const target = await fs.realpath(resolve(base, path));
  const rel = relative(base, target);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) throw new Error("This file is outside the project folder.");
  return {base, target, path:rel};
}
export async function listWorkspace(root: string, path = "") {
  const file = await workspacePath(root, path);
  const entries = await fs.readdir(file.target, {withFileTypes:true});
  return {root:file.base, path:file.path, entries:entries.filter(e => !ignored.has(e.name) && (e.isDirectory() || e.isFile())).sort((a,b) => Number(b.isDirectory())-Number(a.isDirectory()) || a.name.localeCompare(b.name)).slice(0,500).map(e=>({name:e.name,path:join(file.path,e.name),directory:e.isDirectory()}))};
}
export async function readWorkspace(root: string, path: string) {
  const file = await workspacePath(root,path);
  const stat = await fs.stat(file.target);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("Open a text file smaller than 1 MB.");
  const bytes = await fs.readFile(file.target);
  if (bytes.length > MAX_BYTES || bytes.includes(0)) throw new Error("This is not a small text file.");
  const content = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
  return {root:file.base,path:file.path,content,revision:revision(bytes)};
}
// Serialize saves per file so two editor requests cannot both accept an old revision.
const writes = new Map<string, Promise<unknown>>();
export async function saveWorkspace(root: string, path: string, content: string, expected: string) {
  if (typeof content !== "string" || Buffer.byteLength(content) > MAX_BYTES) throw new Error("Keep text files under 1 MB.");
  const {target} = await workspacePath(root,path);
  const before = writes.get(target) || Promise.resolve();
  const pending = before.catch(()=>{}).then(async () => {
    const current = await readWorkspace(root,path);
    if (current.revision !== expected) throw Object.assign(new Error("This file changed on disk. Reload it before saving."), {status:409});
    // O_NOFOLLOW and the open-file stat keep a replaced symlink from redirecting a save.
    const {constants} = await import("node:fs");
    const handle = await fs.open(target, constants.O_RDWR | constants.O_NOFOLLOW);
    try {
      const actual = await handle.readFile();
      if (revision(actual) !== expected) throw Object.assign(new Error("This file changed on disk. Reload it before saving."), {status:409});
      const bytes=Buffer.from(content);let offset=0;
      while(offset<bytes.length) {const {bytesWritten}=await handle.write(bytes,offset,bytes.length-offset,offset);if(!bytesWritten)throw new Error("Could not finish saving the file.");offset+=bytesWritten;}
      await handle.truncate(Buffer.byteLength(content));
    } finally {await handle.close();}
    return {root:current.root,path:current.path,content,revision:revision(content)};
  });
  writes.set(target,pending);
  try {return await pending;} finally {if(writes.get(target)===pending) writes.delete(target);}
}
export const workspaceFileRoutes = new Hono();
workspaceFileRoutes.get("/list", async c => {
  try {return c.json(await listWorkspace(c.req.query("root") || "",c.req.query("path") || ""));}
  catch(error) {return c.json({error:(error as Error).message},400);}
});
workspaceFileRoutes.get("/read", async c => {
  try {return c.json(await readWorkspace(c.req.query("root") || "",c.req.query("path") || ""));}
  catch(error) {return c.json({error:(error as Error).message},400);}
});
workspaceFileRoutes.post("/save", async c => {
  try {
    const raw = await c.req.text(); if(raw.length > MAX_BYTES*6+4096) throw new Error("File too large.");
    const body = JSON.parse(raw);
    return c.json(await saveWorkspace(body.root,body.path,body.content,body.revision));
  } catch(error) {return c.json({error:(error as Error).message},(error as {status?:number}).status === 409 ? 409 : 400);}
});
