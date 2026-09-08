import { Hono } from "hono";
import { SharedItems, SHARED_EXCLUSIONS } from "../services/sharedItems";
import { MultiplayerError, type MultiplayerUser } from "../services/multiplayerStore";
import { imageType } from "../services/chatAttachments";

type Env = { Variables: { user: MultiplayerUser; authenticated: () => boolean } };
export function sharedItemRoutes(items: SharedItems, localHost: (host: string | undefined) => boolean) {
  const app = new Hono<Env>();
  app.get("/", c => c.json(items.list(c.get("user"))));
  app.post("/publish", async c => {
    const user = c.get("user");
    if (user.role !== "owner" || !localHost(c.req.header("host"))) throw new MultiplayerError("Share local files from their own OpenUI desktop", 403);
    const input = await c.req.json();
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    const id = items.publish(user, input.path, input.kind);
    if (input.userId) return c.json(items.share(user, id, input.userId, input.message ?? ""));
    return c.json(items.metadata(user, id), 201);
  });
  app.get("/:id", c => {
    const user = c.get("user"), id = c.req.param("id"), item = items.get(user, id);
    return c.json({ ...items.metadata(user, id), ...items.inventory(item), exclusions: SHARED_EXCLUSIONS });
  });
  app.post("/:id/send", async c => {
    const input = await c.req.json();
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    return c.json(items.share(c.get("user"), c.req.param("id"), input.userId, input.message ?? ""));
  });
  app.delete("/:id/shares/:userId", c => {
    items.revoke(c.get("user"), c.req.param("id"), c.req.param("userId")); return c.json({ ok: true });
  });
  app.delete("/:id", c => { items.remove(c.get("user"), c.req.param("id")); return c.json({ ok: true }); });
  app.get("/:id/content", c => {
    const file = items.read(c.get("user"), c.req.param("id"), c.req.query("path") || "");
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    const inline = c.req.query("inline") === "1";
    const mime = inline ? imageType(file.data) : null;
    if (inline && !mime) throw new MultiplayerError("Only PNG, JPG, GIF and WebP images can open inline");
    c.header("Content-Type", mime || "application/octet-stream");
    c.header("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/'/g, "%27")}`);
    return c.body(file.data);
  });
  app.get("/:id/preview", c => {
    const file = items.read(c.get("user"), c.req.param("id"), c.req.query("path") || "");
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    let text: string | null = null;
    if (file.data.length <= 256 * 1024 && !file.data.includes(0)) {
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(file.data); } catch {}
    }
    const etag = `"${file.version}"`;
    c.header("ETag", etag);
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    return c.json({ name: file.name, text, image: !!imageType(file.data), size: file.data.length, version: file.version });
  });
  return app;
}
