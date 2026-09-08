import { NativeFileSync } from "./nativeFileSync";
import { syncOrigin } from "./sharedSyncClient";

export type PublishingAccount = { origin: string; request: (path: string, method: string, body?: unknown) => Promise<any> };

/** The full path is local input only. The remote account receives a label,
 * opaque publication ID, transport ID and the explicitly named recipient. */
export async function publishFromDesktop(sync: NativeFileSync, account: PublishingAccount, input: { path?: unknown; kind?: unknown; userId?: unknown; message?: unknown }) {
  const intent = await account.request("/native-publish-intents", "POST", { kind: input.kind, userId: input.userId, message: input.message });
  if (typeof intent.userId !== "string") throw new Error("Could not check the sharing account");
  const id = await sync.publish({ origin: account.origin, userId: intent.userId, path: input.path, kind: input.kind }, publication => account.request("/items/register", "POST", publication));
  return input.userId ? account.request(`/items/${id}/send`, "POST", { userId: input.userId, message: input.message ?? "" }) : account.request(`/items/${id}`, "GET");
}

/** A local agent uses its own revocable key, never the desktop's saved login. */
export function agentPublishingAccount(origin: string, authorization: string): PublishingAccount {
  origin = syncOrigin(origin);
  if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) throw new Error("Use your own OpenUI agent key");
  return { origin, request: async (path, method, body) => {
    if (!/^\/(?:native-publish-intents|items\/register|items\/item-[a-f0-9-]{36}(?:\/send)?)$/.test(path)) throw new Error("Invalid publishing action");
    const response = await fetch(`${origin}/api/multiplayer${path}`, { method, headers: { Authorization: authorization, Origin: origin, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(60_000) });
    const data: any = await response.json(); if (!response.ok) throw Object.assign(new Error(data.error || "Could not share this item"), { status: response.status });
    return data;
  } };
}
