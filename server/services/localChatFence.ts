const owners = new Map<string, string>();
const LOCAL_ID = /^[A-Za-z0-9_-]{1,160}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

/** Backend-owned input lock. A browser can neither create nor clear it. */
export function holdLocalChat(sessionId: string, moveId: string) {
  if (!LOCAL_ID.test(sessionId) || !UUID.test(moveId)) throw new Error("Invalid local chat handoff");
  const owner = owners.get(sessionId);
  if (owner && owner !== moveId) throw new Error("This chat already has a handoff to finish");
  owners.set(sessionId, moveId);
}
export function releaseLocalChat(sessionId: string, moveId: string) {
  if (owners.get(sessionId) === moveId) owners.delete(sessionId);
}
export function localChatBlocked(sessionId: string) { return owners.has(sessionId); }
export function assertLocalChatWritable(sessionId: string) {
  if (localChatBlocked(sessionId)) throw new Error("This chat is moving. Continue when it reconnects.");
}
