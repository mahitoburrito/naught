/**
 * Pane can be opened from inside another agent's session: a developer runs
 * it from a Claude Code terminal, or an agent starts it. That session's
 * private settings then ride along in the environment, and every agent Pane
 * starts believes it is a helper of that outer session. Claude Code, for one,
 * then stops saving its conversation, and the chat in Pane stays empty.
 *
 * So Pane steps out of the outer session once, at start. Without a sign of
 * one, the environment is left exactly as it is: settings a person put in
 * their own shell profile are theirs to keep.
 */
const MARKERS = ["CLAUDE_CODE_CHILD_SESSION", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];
const OUTER_SESSION = /^(?:CLAUDECODE$|CLAUDE_|MCP_|ANTHROPIC_BASE_URL$)/;

/** Removes an outer agent session's settings. Returns the names removed. */
export function leaveHostSession(env: Record<string, string | undefined> = process.env): string[] {
  if (!MARKERS.some(name => env[name])) return [];
  const removed = Object.keys(env).filter(name => OUTER_SESSION.test(name));
  for (const name of removed) delete env[name];
  return removed.sort();
}
