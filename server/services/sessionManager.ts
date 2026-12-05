import { withPaneBrowser } from "./agentModels";
import { agentPath } from "./agentCli";
import { exec as execCb } from "child_process";
import { promisify } from "util";
import * as pty from "node-pty";
import { existsSync, mkdirSync, readdirSync } from "fs";
import { join, basename } from "path";
import { homedir } from "os";
import type { Session, DetectedRepo } from "../types";
import { loadBuffer, loadState, saveState } from "./persistence";
import { generateSessionTitle, fallbackSessionTitleFromHistory } from "./titleGenerator";
import { assertLocalChatWritable, localChatBlocked } from "./localChatFence";

import { recordAgentOutput, resetAgentScreen } from "./agentChatControl";
import { recordEvent } from "./sessionRecorder";

const execAsync = promisify(execCb);

const QUIET = !!process.env.OPENUI_QUIET;
const log = QUIET ? (..._args: any[]) => {} : console.log.bind(console);
const logError = QUIET ? (..._args: any[]) => {} : console.error.bind(console);

function stripTerminalControls(value: string): string {
  return value
    .replace(/\x1B(?:\[[0-?]*[ -/]*[@-~]|[@-_])/g, "")
    .replace(/\r/g, "\n");
}

export function isAgentInputPromptReady(session: Session): boolean {
  if (!session.pty || session.isRestored) return false;

  const terminalText = stripTerminalControls(session.outputBuffer.join("").slice(-64_000));
  const agentId = session.agentId.toLowerCase();

  if (agentId.includes("codex")) {
    const hint = terminalText.lastIndexOf("Ask Codex to do anything");
    // A menu can follow an old prompt in the scrollback. Never treat its
    // highlighted choice as the chat composer, even after the idle watchdog.
    const gates = /Do\s*you\s*trust|Trust\s*this\s*(?:folder|directory|workspace)|Sign\s*in\s*with\s*ChatGPT|Sign\s*in\s*to\s*Codex|Would\s*you\s*like\s*to\s*(?:run|approve|allow)|Press\s*enter\s*to\s*(?:confirm|continue)|enter\s*continue\s*·\s*esc\s*skip/gi;
    const lastGate = Array.from(terminalText.matchAll(gates)).at(-1)?.index ?? -1;
    if (lastGate >= hint && lastGate !== -1) return false;
    if (["idle", "waiting_input"].includes(session.status)) return true;
    const legacyComposer =
      /model:[ \t]*(?!loading\b)\S+/i.test(terminalText) &&
      /directory:[ \t]*(?!loading\b)\S+/i.test(terminalText) &&
      (/permissions:/i.test(terminalText) || hint !== -1);
    // Codex 0.162 moved the model and directory into a compact footer. Its
    // placeholder also appears while loading, so require the loaded footer.
    const compactComposer = hint !== -1 &&
      /\?\s*for\s*shortcuts/i.test(terminalText) &&
      /\b(?:GPT-[\w.-]+|o\d[\w.-]*)[^\r\n]{0,160}·\s*\S/i.test(terminalText);
    return /OpenAI\s*Codex/i.test(terminalText) && (legacyComposer || compactComposer);
  }

  if (["idle", "waiting_input"].includes(session.status)) return true;
  if (agentId.includes("claude")) {
    return (
      /Claude\s*Code/i.test(terminalText) &&
      (/Try\s*["']/i.test(terminalText) || /bypass\s*permissions\s*on/i.test(terminalText))
    );
  }

  return false;
}

export const DEFAULT_PTY_COLS = 80;
export const DEFAULT_PTY_ROWS = 24;

// Get the OpenUI plugin directory path
function getPluginDir(): string | null {
  const homePluginDir = join(homedir(), ".openui", "claude-code-plugin");
  const homePluginJson = join(homePluginDir, ".claude-plugin", "plugin.json");
  if (existsSync(homePluginJson)) {
    return homePluginDir;
  }

  // Packaged Electron app: extraResources copies plugin to process.resourcesPath
  try {
    const resourcesPlugin = join(process.resourcesPath, "claude-code-plugin");
    const resourcesPluginJson = join(resourcesPlugin, ".claude-plugin", "plugin.json");
    if (existsSync(resourcesPluginJson)) {
      return resourcesPlugin;
    }
  } catch {
    // process.resourcesPath may not exist outside Electron
  }

  // Dev mode / npm package: walk up from compiled output to find project root
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    dir = join(dir, "..");
    const candidate = join(dir, "claude-code-plugin", ".claude-plugin", "plugin.json");
    if (existsSync(candidate)) {
      return join(dir, "claude-code-plugin");
    }
  }

  return null;
}

// Inject --plugin-dir flag for Claude commands if plugin is available
export function injectPluginDir(command: string, agentId: string): string {
  if (agentId !== "claude") return command;
  const executable = command.match(/^\s*(?:command\s+)?claude(?=\s|$)/);
  if (!executable) return command;
  // Pane launches the CLI itself. Interactive shell aliases may add channels,
  // extra approval gates, or unrelated wrappers to an otherwise plain launch.
  const args = command.slice(executable[0].length);
  const direct = `command claude${args}`;
  const pluginDir = getPluginDir();
  if (!pluginDir || command.includes("--plugin-dir")) return direct;
  const quoted = `'${pluginDir.replace(/'/g, `'\\''`)}'`;
  log(`[plugin] Injecting plugin-dir: ${pluginDir}`);
  return `command claude --plugin-dir ${quoted}${args}`;
}

// Get git branch for a directory
async function getGitBranch(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execAsync("git rev-parse --abbrev-ref HEAD", { cwd });
    return stdout.trim();
  } catch {
    return null;
  }
}

// Get git root directory
async function getGitRoot(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execAsync("git rev-parse --show-toplevel", { cwd });
    return stdout.trim();
  } catch {
    return null;
  }
}

// Get the main worktree (mother repo) path
async function getMainWorktree(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execAsync("git worktree list --porcelain", { cwd });
    const match = stdout.match(/^worktree (.+)$/m);
    if (match) {
      return match[1];
    }
  } catch {
    // Not a git repo
  }
  return null;
}

// Create a git worktree for a branch
export async function createWorktree(params: {
  cwd: string;
  branchName: string;
  baseBranch: string;
}): Promise<{ success: boolean; worktreePath?: string; error?: string }> {
  const { cwd, branchName, baseBranch } = params;
  const gitRoot = await getGitRoot(cwd);

  if (!gitRoot) {
    return { success: false, error: "Not a git repository" };
  }

  const repoName = basename(gitRoot);
  const worktreesDir = join(gitRoot, "..", `${repoName}-worktrees`);

  if (!existsSync(worktreesDir)) {
    mkdirSync(worktreesDir, { recursive: true });
  }

  const dirName = branchName.replace(/\//g, "-");
  const worktreePath = join(worktreesDir, dirName);

  if (existsSync(worktreePath)) {
    try {
      const { stdout } = await execAsync("git rev-parse --abbrev-ref HEAD", { cwd: worktreePath });
      const currentBranch = stdout.trim();
      if (currentBranch === branchName) {
        return { success: true, worktreePath };
      }
      return { success: false, error: `Worktree directory already exists at ${worktreePath} but is on branch '${currentBranch}', not '${branchName}'` };
    } catch {
      return { success: false, error: `Worktree directory exists at ${worktreePath} but is not a valid git worktree` };
    }
  }

  try {
    await execAsync("git fetch origin", { cwd: gitRoot });
  } catch {
    // Ignore fetch errors
  }

  try {
    // Try local branch first
    try {
      await execAsync(`git rev-parse --verify ${branchName}`, { cwd: gitRoot });
      await execAsync(`git worktree add "${worktreePath}" ${branchName}`, { cwd: gitRoot });
    } catch {
      // Try remote branch
      try {
        await execAsync(`git rev-parse --verify origin/${branchName}`, { cwd: gitRoot });
        await execAsync(`git worktree add --track -b ${branchName} "${worktreePath}" origin/${branchName}`, { cwd: gitRoot });
      } catch {
        // Create new branch from base
        await execAsync(`git worktree add -b ${branchName} "${worktreePath}" origin/${baseBranch}`, { cwd: gitRoot });
      }
    }

    return { success: true, worktreePath };
  } catch (e: any) {
    // Probe Agent Error Log Trigger
    logError("[PRBE_ERROR_EgPYEx] [worktree] Failed:", e.message);
    return { success: false, error: e.message };
  }
}

// Preserve working state by stashing uncommitted changes
async function preserveWorkingState(gitRoot: string): Promise<{ method: 'stash' | 'commit' | 'clean'; stashRef?: string }> {
  try {
    const { stdout } = await execAsync("git status --porcelain", { cwd: gitRoot });
    const statusOutput = stdout.trim();

    if (!statusOutput) {
      return { method: 'clean' };
    }

    const stashMsg = `openui-preserve-${Date.now()}`;
    try {
      await execAsync(`git stash push -m "${stashMsg}" --include-untracked`, { cwd: gitRoot });
      log(`[worktree] Stashed changes in ${gitRoot}: ${stashMsg}`);
      return { method: 'stash', stashRef: stashMsg };
    } catch {
      try {
        await execAsync('git add -A', { cwd: gitRoot });
        await execAsync('git commit -am "openui: preserve WIP [skip ci]"', { cwd: gitRoot });
        log(`[worktree] Auto-committed changes in ${gitRoot}`);
        return { method: 'commit' };
      } catch {
        // Probe Agent Error Log Trigger
        logError(`[PRBE_ERROR_jT5sFi] [worktree] Failed to preserve state in ${gitRoot}`);
        return { method: 'clean' };
      }
    }
  } catch {
    return { method: 'clean' };
  }
}

// Scan a directory for child git repositories
export async function scanReposInDirectory(dirPath: string): Promise<DetectedRepo[]> {
  const repos: DetectedRepo[] = [];

  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;

      const entryPath = join(dirPath, entry.name);
      const gitPath = join(entryPath, ".git");

      if (!existsSync(gitPath)) continue;

      const name = entry.name;
      const branch = (await getGitBranch(entryPath)) || "unknown";

      let dirty = false;
      try {
        const { stdout } = await execAsync("git status --porcelain", { cwd: entryPath });
        dirty = stdout.trim().length > 0;
      } catch {}

      let defaultBranch = "main";
      try {
        const { stdout } = await execAsync("git symbolic-ref refs/remotes/origin/HEAD", { cwd: entryPath });
        defaultBranch = stdout.trim().replace("refs/remotes/origin/", "");
      } catch {}

      repos.push({ name, path: entryPath, branch, dirty, defaultBranch });
    }
  } catch (e) {
    // Probe Agent Error Log Trigger
    logError(`[PRBE_ERROR_qf7a3F] [scan] Failed to scan ${dirPath}:`, e);
  }

  return repos;
}

// Create worktrees across multiple repos
export async function createMultiRepoWorktrees(params: {
  repos: { name: string; path: string; defaultBranch?: string }[];
  branchName: string;
  mode: 'current' | 'main';
  baseBranch: string;
}): Promise<{
  worktreePaths: Record<string, string>;
  stashRefs: Record<string, string>;
  errors: Record<string, string>;
}> {
  const { repos, branchName, mode, baseBranch } = params;
  const worktreePaths: Record<string, string> = {};
  const stashRefs: Record<string, string> = {};
  const errors: Record<string, string> = {};

  for (const repo of repos) {
    const preserveResult = await preserveWorkingState(repo.path);
    if (preserveResult.stashRef) {
      stashRefs[repo.name] = preserveResult.stashRef;
    }

    let repoBaseBranch: string;
    if (mode === 'current') {
      repoBaseBranch = (await getGitBranch(repo.path)) || baseBranch;
    } else {
      repoBaseBranch = repo.defaultBranch || baseBranch;
    }

    const result = await createWorktree({
      cwd: repo.path,
      branchName,
      baseBranch: repoBaseBranch,
    });

    if (result.success && result.worktreePath) {
      worktreePaths[repo.name] = result.worktreePath;
      log(`[multi-worktree] Created worktree for ${repo.name}: ${result.worktreePath}`);
    } else {
      errors[repo.name] = result.error || "Unknown error";
      // Probe Agent Error Log Trigger
      logError(`[PRBE_ERROR_DaKFLF] [multi-worktree] Failed for ${repo.name}: ${result.error}`);
    }
  }

  return { worktreePaths, stashRefs, errors };
}

const MAX_BUFFER_SIZE = 5000;
const TITLE_PROMPT_HISTORY_LIMIT = 8;
const TITLE_UPDATE_DEBOUNCE_MS = 1200;

export const sessions = new Map<string, Session>();
const titleGenerationTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Actual port the server is listening on — set by setServerPort() after bind
let serverPort: number = 6968;
export function setServerPort(port: number) { serverPort = port; }
export function getServerPort(): number { return serverPort; }

function broadcastSessionName(sessionId: string, name: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  for (const client of session.clients) {
    if (client.readyState === 1) {
      client.send(JSON.stringify({ type: "nameGenerated", name }));
    }
  }
}

/**
 * A chat is named after its first prompt. The composer names a chat as it
 * sends; a prompt typed straight into the console, or sent before Pane was
 * watching, is found here, in the conversation itself.
 */
export function nameSessionFromTranscript(sessionId: string, entries: { role?: string; text?: string }[]) {
  const session = sessions.get(sessionId);
  if (!session || session.customName || session.titlePromptHistory?.length) return;
  const first = entries.find(entry => entry?.role === "user" && typeof entry.text === "string" && entry.text.trim() && !entry.text.trim().startsWith("/"));
  if (first?.text) scheduleSessionTitleGeneration(sessionId, first.text);
}

export function scheduleSessionTitleGeneration(sessionId: string, prompt: string, options: { localOnly?: boolean } = {}) {
  const session = sessions.get(sessionId);
  const titlePrompt = prompt.trim();
  if (!session || !titlePrompt || /^\/(?:[a-z][\w.:-]*(?:\s|$)|$)/i.test(titlePrompt)) return;

  // A user-edited name lives in the same field as generated titles. Only keep
  // ripening while the visible name is still the title OpenUI generated.
  if (session.customName && session.customName !== session.generatedTitle) return;

  const history = session.titlePromptHistory ?? [];
  if (history[history.length - 1] !== titlePrompt) {
    const next = [...history, titlePrompt];
    session.titlePromptHistory = next.length > TITLE_PROMPT_HISTORY_LIMIT ? [next[0], ...next.slice(-(TITLE_PROMPT_HISTORY_LIMIT - 1))] : next;
  }
  session.nameGenerated = true;

  // Show a readable name immediately while a provider refines it in the background.
  if (!session.customName) {
    session.customName = session.generatedTitle = fallbackSessionTitleFromHistory(titlePrompt, session.titlePromptHistory);
    saveState(sessions);
    broadcastSessionName(sessionId, session.customName);
  }

  const existingTimer = titleGenerationTimers.get(sessionId);
  if (existingTimer) clearTimeout(existingTimer);

  const timer = setTimeout(() => {
    titleGenerationTimers.delete(sessionId);
    const currentAtStart = sessions.get(sessionId);
    if (!currentAtStart) return;
    const requestedHistory = currentAtStart.titlePromptHistory;
    const previousName = currentAtStart.customName;

    const pending = options.localOnly ? Promise.resolve(fallbackSessionTitleFromHistory(titlePrompt, requestedHistory)) : generateSessionTitle({
      prompt: titlePrompt,
      promptHistory: currentAtStart.titlePromptHistory,
      agentName: currentAtStart.agentName,
      cwd: currentAtStart.cwd,
      ticketTitle: currentAtStart.ticketTitle,
      gitBranch: currentAtStart.gitBranch,
    });
    void pending.then((name) => {
      const current = sessions.get(sessionId);
      if (!current || current !== currentAtStart || current.titlePromptHistory !== requestedHistory || current.customName !== previousName) return;
      if (current.customName && current.customName !== current.generatedTitle) return;
      if (!name || name === current.generatedTitle) return;

      current.customName = name;
      current.generatedTitle = name;
      current.nameGenerated = true;
      saveState(sessions);
      broadcastSessionName(sessionId, name);
    }).catch((error: any) => {
      logError(`[PRBE_ERROR_titleGeneration] [session] Failed to generate title for ${sessionId}: ${error?.message || error}`);
    });
  }, TITLE_UPDATE_DEBOUNCE_MS);

  titleGenerationTimers.set(sessionId, timer);
}

export function getActiveSessionCount(): number {
  let count = 0;
  for (const [, session] of sessions) {
    if (session.pty) count++;
  }
  return count;
}

export async function createSession(params: {
  sessionId: string;
  agentId: string;
  agentName: string;
  command: string;
  cwd: string;
  nodeId: string;
  customName?: string;
  customColor?: string;
  ticketId?: string;
  ticketTitle?: string;
  ticketUrl?: string;
  branchName?: string;
  baseBranch?: string;
  createWorktreeFlag?: boolean;
  ticketPromptTemplate?: string;
  initialPrompt?: string;
  autoCareful?: boolean;
  multiRepoMode?: 'current' | 'main';
  additionalRepos?: { name: string; path: string; defaultBranch?: string }[];
  beforeStart?: (cwd: string) => Promise<void>;
}): Promise<{ session: Session; cwd: string; gitBranch?: string }> {
  const {
    sessionId,
    agentId,
    agentName,
    command,
    cwd: originalCwd,
    nodeId,
    customName,
    customColor,
    ticketId,
    ticketTitle,
    ticketUrl,
    branchName,
    baseBranch,
    createWorktreeFlag,
    ticketPromptTemplate,
    initialPrompt,
    autoCareful,
    multiRepoMode,
    additionalRepos,
    beforeStart,
  } = params;

  assertLocalChatWritable(sessionId);

  let workingDir = originalCwd;
  let worktreePath: string | undefined;
  let mainRepoPath: string | undefined;
  let gitBranch: string | null = null;
  let worktreePaths: Record<string, string> | undefined;
  let stashRefs: Record<string, string> | undefined;
  let worktreeMode: 'current' | 'main' | undefined;

  if (createWorktreeFlag && branchName && baseBranch) {
    if (additionalRepos && additionalRepos.length > 0 && multiRepoMode) {
      const multiResult = await createMultiRepoWorktrees({
        repos: additionalRepos,
        branchName,
        mode: multiRepoMode,
        baseBranch,
      });

      worktreePaths = multiResult.worktreePaths;
      stashRefs = Object.keys(multiResult.stashRefs).length > 0 ? multiResult.stashRefs : undefined;
      worktreeMode = multiRepoMode;
      gitBranch = branchName;

      log(`[session] Multi-repo worktrees created: ${Object.keys(worktreePaths).join(', ')}`);

      for (const [repoName, error] of Object.entries(multiResult.errors)) {
        // Probe Agent Error Log Trigger
        logError(`[PRBE_ERROR_H1Xq5O] [session] Worktree failed for ${repoName}: ${error}`);
      }
    } else {
      const result = await createWorktree({ cwd: originalCwd, branchName, baseBranch });
      if (result.success && result.worktreePath) {
        workingDir = result.worktreePath;
        worktreePath = result.worktreePath;
        mainRepoPath = originalCwd;
        gitBranch = branchName;
      }
    }
  }

  if (!mainRepoPath) {
    const detectedMainRepo = await getMainWorktree(workingDir);
    if (detectedMainRepo && detectedMainRepo !== workingDir) {
      mainRepoPath = detectedMainRepo;
    }
  }

  if (!gitBranch) {
    gitBranch = await getGitBranch(workingDir);
  }

  // Validate working directory exists before spawning
  if (!existsSync(workingDir)) {
    log(`[session] Working directory does not exist: ${workingDir}, falling back to home`);
    workingDir = homedir();
  }

  if (beforeStart) {
    await beforeStart(workingDir);
  }
  assertLocalChatWritable(sessionId);

  // Use the user's default shell and spawn as login shell to source their profile
  const shell = process.platform === "win32"
    ? "powershell.exe"
    : process.env.SHELL || "/bin/zsh";

  let ptyProcess: pty.IPty;
  try {
    ptyProcess = pty.spawn(shell, ["--login"], {
      name: "xterm-256color",
      cwd: workingDir,
      env: (() => {
        // Inherit the parent env, but strip NO_COLOR (which makes Claude Code
        // and other CLIs render their UI monochrome) and force color on. The
        // xterm renderer has a full ANSI theme, so color is always supported here.
        const { NO_COLOR, ...rest } = process.env;
        return {
          ...rest,
          TERM: "xterm-256color",
          COLORTERM: "truecolor",
          FORCE_COLOR: "1",
          OPENUI_SESSION_ID: sessionId,
          OPENUI_PORT: String(serverPort),
          // `pane chats …`: how an agent asks to start and steer other chats.
          PATH: agentPath(),
        };
      })() as Record<string, string>,
      cols: DEFAULT_PTY_COLS,
      rows: DEFAULT_PTY_ROWS,
    });
  } catch (e: any) {
    // Probe Agent Error Log Trigger
    logError(`[PRBE_ERROR_nsfUhY] [session] Failed to spawn PTY (shell=${shell}, cwd=${workingDir}): ${e.message}`);
    throw new Error(`Failed to spawn terminal: ${e.message}. Shell: ${shell}, CWD: ${workingDir}`);
  }

  const now = Date.now();
  const session: Session = {
    pty: ptyProcess,
    agentId,
    agentName,
    command,
    cwd: workingDir,
    originalCwd: mainRepoPath,
    gitBranch: gitBranch || undefined,
    worktreePath,
    worktreePaths,
    worktreeMode,
    stashRefs,
    createdAt: new Date().toISOString(),
    clients: new Set(),
    outputBuffer: [],
    status: "idle",
    lastOutputTime: now,
    lastInputTime: 0,
    recentOutputSize: 0,
    customName,
    customColor,
    nodeId,
    isRestored: false,
    ticketId,
    ticketTitle,
    ticketUrl,
  };

  sessions.set(sessionId, session);

  let commandLaunched = false;
  let startupInputsScheduled = false;
  let claudePromptReady = agentId !== "claude";
  let claudeStartupTail = "";

  const writePromptAfter = (text: string, delay: number) => {
    setTimeout(() => {
      if (session.pty !== ptyProcess || localChatBlocked(sessionId)) return;
      const terminalText = text.includes("\n")
        ? `\x1b[200~${text}\x1b[201~`
        : text;
      ptyProcess.write(terminalText);
      setTimeout(() => {
        if (session.pty === ptyProcess && !localChatBlocked(sessionId)) ptyProcess.write("\r");
      }, 80);
    }, delay);
  };

  const scheduleStartupInputs = () => {
    if (startupInputsScheduled || !commandLaunched || !claudePromptReady) return;
    startupInputsScheduled = true;
    let promptDelay = agentId === "claude" ? 300 : 900;

    if (agentId === "claude" && autoCareful !== false) {
      writePromptAfter("/careful", promptDelay);
      promptDelay += 2000;
    }

    if (ticketUrl) {
      const defaultTemplate = "Here is the ticket for this session: {{url}}\n\nPlease use the Linear MCP tool or fetch the URL to read the full ticket details before starting work.";
      const template = ticketPromptTemplate || defaultTemplate;
      const ticketPrompt = template
        .replace(/\{\{url\}\}/g, ticketUrl)
        .replace(/\{\{id\}\}/g, ticketId || "")
        .replace(/\{\{title\}\}/g, ticketTitle || "");
      writePromptAfter(ticketPrompt, promptDelay);
      promptDelay += 1800;
    }

    if (worktreePaths && Object.keys(worktreePaths).length > 1) {
      const repoLines = Object.entries(worktreePaths)
        .map(([name, path]) => `- ${name}: ${path}`)
        .join("\n");
      const contextPrompt = `This session has worktrees across multiple repos:\n${repoLines}\n\nAll repos are on branch: ${branchName}\nCoordinate changes across all repos as needed.`;
      writePromptAfter(contextPrompt, promptDelay);
      promptDelay += 1800;
    }

    const starterPrompt = initialPrompt?.trim();
    if (starterPrompt) {
      writePromptAfter(starterPrompt.slice(0, 12000), promptDelay);
    }
  };

  // Output decay + stale status watchdog
  const resetInterval = setInterval(() => {
    if (!sessions.has(sessionId) || !session.pty) {
      clearInterval(resetInterval);
      return;
    }
    session.recentOutputSize = Math.max(0, session.recentOutputSize - 50);

    // Watchdog: if plugin hasn't reported in 30s and session looks stuck, reset the lock
    // so PTY-based auto-detect can kick back in
    const now = Date.now();
    if (session.pluginReportedStatus && session.lastPluginStatusTime) {
      const silentFor = now - session.lastPluginStatusTime;
      if (silentFor > 30000) {
        log(`[watchdog] Plugin silent for ${Math.round(silentFor / 1000)}s on ${sessionId}, resetting pluginReportedStatus`);
        session.pluginReportedStatus = false;
      }
    }

    // Watchdog: if status is "running" or "tool_calling" but no PTY output for 60s,
    // transition to "idle" so the UI doesn't look frozen
    if ((session.status === "running" || session.status === "tool_calling") && session.lastOutputTime) {
      const outputSilent = now - session.lastOutputTime;
      if (outputSilent > 60000) {
        log(`[watchdog] No output for ${Math.round(outputSilent / 1000)}s on ${sessionId}, transitioning to idle`);
        session.status = "idle";
        session.currentTool = undefined;
        for (const client of session.clients) {
          if (client.readyState === 1) {
            client.send(JSON.stringify({
              type: "status",
              status: "idle",
              isRestored: session.isRestored,
            }));
          }
        }
      }
    }
  }, 500);

  // PTY exit handler — detect when Claude goes offline
  ptyProcess.onExit(({ exitCode, signal }) => {
    log(`[session] PTY exited for ${sessionId} (code=${exitCode}, signal=${signal})`);
    recordEvent(sessionId, "exited", { status: String(exitCode ?? signal ?? "") });
    session.status = "disconnected";
    session.pty = null;

    for (const client of session.clients) {
      if (client.readyState === 1) {
        client.send(JSON.stringify({ type: "exit", exitCode, signal }));
      }
    }
  });

  // PTY output handler
  ptyProcess.onData((data: string) => {
    recordAgentOutput(session, data);
    session.outputBuffer.push(data);
    if (session.outputBuffer.length > MAX_BUFFER_SIZE) {
      session.outputBuffer.shift();
    }

    session.lastOutputTime = Date.now();
    session.recentOutputSize += data.length;

    if (agentId === "claude" && !claudePromptReady) {
      claudeStartupTail = `${claudeStartupTail}${data}`.slice(-16_000);
      const startupText = stripTerminalControls(claudeStartupTail);
      if (
        /Claude\s*Code/i.test(startupText) &&
        (/Try\s*["']/i.test(startupText) || /bypass\s*permissions\s*on/i.test(startupText))
      ) {
        claudePromptReady = true;
        setTimeout(scheduleStartupInputs, 250);
      }
    }

    // Auto-detect running status from PTY output
    // Works when plugin hasn't reported yet OR when plugin has gone silent
    if (session.status === "idle" && !session.pluginReportedStatus) {
      session.status = "running";
      for (const client of session.clients) {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            type: "status",
            status: "running",
            isRestored: session.isRestored,
          }));
        }
      }
    }

    for (const client of session.clients) {
      if (client.readyState === 1) {
        client.send(JSON.stringify({ type: "output", data }));
      }
    }
  });

  // Run the command
  const finalCommand = injectPluginDir(withPaneBrowser(command, agentId, process.env.PANE_BROWSER_MCP), agentId);
  log(`[pty-write] Writing command: ${finalCommand}`);
  setTimeout(() => {
    if (session.pty !== ptyProcess || localChatBlocked(sessionId)) return;
    ptyProcess.write(`${finalCommand}\r`);
    commandLaunched = true;
    scheduleStartupInputs();
  }, 300);

  log(`[session] Created ${sessionId} for ${agentName}${ticketId ? ` (ticket: ${ticketId})` : ""}`);
  return { session, cwd: workingDir, gitBranch: gitBranch || undefined };
}

export function deleteSession(sessionId: string) {
  assertLocalChatWritable(sessionId);
  const session = sessions.get(sessionId);
  if (!session) return false;

  if (session.pty) session.pty.kill();
  if (session.stateTrackerPty) session.stateTrackerPty.kill();

  resetAgentScreen(session);
  sessions.delete(sessionId);
  log(`[session] Killed ${sessionId}`);
  return true;
}

/**
 * Loads the saved chats, all stopped. Returns the ones to start again: Claude
 * and Codex chats whose agent was running when Pane last closed. They reopen
 * the same conversation; a chat the user had already stopped stays stopped.
 */
export async function restoreSessions(): Promise<string[]> {
  const state = loadState();
  const wasRunning: string[] = [];

  log(`[restore] Found ${state.nodes.length} saved sessions`);

  for (const node of state.nodes) {
    const buffer = loadBuffer(node.sessionId);
    const gitBranch = await getGitBranch(node.cwd);

    const session: Session = {
      pty: null,
      agentId: node.agentId,
      agentName: node.agentName,
      command: node.command,
      cwd: node.cwd,
      originalCwd: node.originalCwd,
      gitBranch: gitBranch || undefined,
      createdAt: node.createdAt,
      clients: new Set(),
      outputBuffer: buffer,
      status: "disconnected",
      lastOutputTime: 0,
      lastInputTime: 0,
      recentOutputSize: 0,
      restoredActivityAt: node.lastActivityAt,
      customName: node.customName,
      generatedTitle: node.generatedTitle,
      titlePromptHistory: node.titlePromptHistory,
      customColor: node.customColor,
      notes: node.notes,
      nodeId: node.nodeId,
      isRestored: true,
      worktreePaths: node.worktreePaths,
      launchCheckpoint: node.launchCheckpoint,
      claudeSessionId: node.claudeSessionId,
      codexSessionId: node.codexSessionId,
      parentSessionId: node.parentSessionId,
    };

    sessions.set(node.sessionId, session);
    if (node.running && /claude|codex/i.test(node.agentId)) wasRunning.push(node.sessionId);
    log(`[restore] Restored ${node.sessionId} (${node.agentName}) branch: ${gitBranch || "none"}`);
  }
  return wasRunning;
}
