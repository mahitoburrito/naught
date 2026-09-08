import { MultiplayerError } from "./multiplayerStore";

/** Preserve every item across pages while leaving room for the MCP envelope. */
export function nativeToolPage<T extends { id: string }>(items: T[], cursor?: string) {
  const sorted = [...items].sort((a, b) => a.id.localeCompare(b.id));
  const index = cursor ? sorted.findIndex(item => item.id === cursor) : -1;
  if (cursor && index < 0) throw new MultiplayerError("Local items changed. Start the list again without a cursor.", 409);
  const page: T[] = [];
  for (const item of sorted.slice(index + 1)) {
    if (page.length === 10 || Buffer.byteLength(JSON.stringify([...page, item])) > 6000) break;
    page.push(item);
  }
  if (!page.length && index + 1 < sorted.length) throw new MultiplayerError("This item's path is too long to show in a tool reply. Use shorter local names.", 409);
  return { items: page, nextCursor: index + 1 + page.length < sorted.length ? page.at(-1)!.id : null };
}
