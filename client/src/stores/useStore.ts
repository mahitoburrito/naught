import type { FocusLayout } from "../utils/focusLayout";
import type { AppearanceMode } from "../theme/useColorScheme";
import { create } from "zustand";
import { cleanAgentSetup, type AgentSetup, type ChatAgentId, type LaunchAgentId } from "../utils/agentSetup";
import { Node } from "@xyflow/react";
import {
  DEFAULT_APPEARANCE,
  clampTerminalFontSize,
  isFocusBackdropId,
  isTerminalFontFamilyId,
  isTerminalThemeId,
  isWorkspaceBackgroundId,
  type FocusBackdropId,
  type TerminalFontFamilyId,
  type TerminalThemeId,
  type WorkspaceBackgroundId,
} from "../theme/appearance";

// localStorage keys for crash-resilient UI state
const STORAGE_KEY = "openui-desktop-ui-state";

export interface Agent {
  id: string;
  name: string;
  command: string;
  description: string;
  color: string;
  icon: string;
}

export type AgentStatus = "running" | "waiting_input" | "tool_calling" | "idle" | "disconnected" | "error" | "creating";
export type BrowserOpenSource = "manual" | "chat-click" | "chat-auto";

export interface CheckpointSummary {
  id: string;
  repoRoot: string;
  name: string;
  createdAt: number;
  files: { path: string; exists: boolean }[];
  source?: "manual" | "session-launch";
  sessionId?: string;
  nodeId?: string;
}

export interface AgentChangeSummary {
  sessionId: string;
  nodeId: string;
  repoRoot: string;
  changedFileCount: number;
  added: number;
  removed: number;
  summary: string;
  files: {
    path: string;
    status: string;
    added: number;
    removed: number;
    untracked: boolean;
  }[];
}

export interface AgentSession {
  id: string;
  sessionId: string;
  agentId: string;
  agentName: string;
  command: string;
  color: string;
  createdAt: string;
  lastActivityAt?: number;
  cwd: string;
  originalCwd?: string; // Mother repo path when using worktrees
  gitBranch?: string;
  status: AgentStatus;
  customName?: string;
  customColor?: string;
  notes?: string;
  isRestored?: boolean;
  // Linear ticket info
  ticketId?: string;
  ticketTitle?: string;
  // Current tool being used (from plugin)
  currentTool?: string;
  // Multi-repo worktree paths
  worktreePaths?: Record<string, string>;
  // Restore point captured before this session started
  launchCheckpoint?: CheckpointSummary;
  // Current uncommitted changes in this session's repo
  changeSummary?: AgentChangeSummary;
  // The chat whose agent started this one (`pane chats start`).
  parentSessionId?: string;
  // This chat's agent is asking to start other chats and waits for an answer.
  spawnRequest?: { id: string; count: number; reason: string };
}

export interface DeletedSession {
  sessionId: string; nodeId: string; sessionName: string;
  session?: AgentSession; node?: Node; focused?: boolean;
}
export interface DeleteToast {
  sessionId: string;
  nodeId: string;
  sessionName: string;
  items?: DeletedSession[];
  expiresAt?: number;
  timeout: ReturnType<typeof setTimeout>;
}

// "focus" is the workspace: the home view. "canvas" is kept as an accepted
// value for older callers and means "go home"; the canvas itself is now a
// side panel (canvasPanelOpen) that floats over the workspace.
export type ViewMode = "canvas" | "focus" | "markdown" | "diff" | "research";
export type SidePanelTab = "canvas" | "timeline" | "log";
export type SessionListGrouping = "status" | "recent" | "project";
export type StatusFilter = AgentStatus | "all";

export interface AgentActivityEvent {
  id: string;
  nodeId: string;
  sessionId: string;
  title: string;
  body: string;
  status: AgentStatus;
  color: string;
  repoPath?: string;
  createdAt: number;
}

export interface LaunchPromptTemplate {
  id: string;
  name: string;
  description: string;
  prompt: string;
  builtIn?: boolean;
}

export const DEFAULT_LAUNCH_PROMPT_TEMPLATES: LaunchPromptTemplate[] = [];

export interface CanvasLayoutSnapshot {
  id: string;
  name: string;
  createdAt: number;
  positions: Record<string, { x: number; y: number }>;
}

// Diff viewer presentation preferences
export type DiffLayout = "unified" | "split";
export type DiffTheme =
  | "github-dark"
  | "github-light"
  | "one-dark-pro"
  | "dracula"
  | "nord"
  | "vitesse-dark";
export const DIFF_THEMES: DiffTheme[] = [
  "github-dark",
  "github-light",
  "one-dark-pro",
  "dracula",
  "nord",
  "vitesse-dark",
];

interface AppState {
  // Config
  launchCwd: string;
  setLaunchCwd: (cwd: string) => void;
  recentWorkingDirectories: string[];
  rememberWorkingDirectory: (cwd: string) => void;
  agentSetups: Partial<Record<ChatAgentId, AgentSetup>>;
  lastChatAgent: LaunchAgentId;
  focusPickerOpen: boolean;
  setFocusPickerOpen: (open: boolean) => void;
  rememberAgentSetup: (agent: ChatAgentId, setup: AgentSetup) => void;
  editorRoot: string;
  editorOpen: boolean;
  openEditor: (root: string) => void;
  setEditorOpen: (open: boolean) => void;

  // Agents
  agents: Agent[];
  setAgents: (agents: Agent[]) => void;

  // Sessions / Nodes
  sessions: Map<string, AgentSession>;
  addSession: (nodeId: string, session: AgentSession) => void;
  updateSession: (nodeId: string, updates: Partial<AgentSession>) => void;
  removeSession: (nodeId: string) => void;

  // Canvas
  nodes: Node[];
  setNodes: (nodes: Node[]) => void;
  addNode: (node: Node) => void;
  updateNode: (nodeId: string, updates: Partial<Node>) => void;
  removeNode: (nodeId: string) => void;

  // UI State
  selectedNodeId: string | null;
  setSelectedNodeId: (id: string | null) => void;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  addAgentModalOpen: boolean;
  setAddAgentModalOpen: (open: boolean) => void;
  newSessionModalOpen: boolean;
  setNewSessionModalOpen: (open: boolean) => void;
  newSessionForNodeId: string | null;
  setNewSessionForNodeId: (nodeId: string | null) => void;
  newSessionInitialPrompt: string;
  launchingAgents: string[];
  agentLaunchError: string | null;
  setNewSessionInitialPrompt: (prompt: string) => void;
  todosPanelOpen: boolean;
  setTodosPanelOpen: (open: boolean) => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  activityCenterOpen: boolean;
  setActivityCenterOpen: (open: boolean) => void;
  activityLastSeenAt: number;

  // Session List Panel
  sessionListOpen: boolean;
  setSessionListOpen: (open: boolean) => void;
  statusFilter: StatusFilter;
  setStatusFilter: (filter: StatusFilter) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  // Collapsed project groups in the session list (keyed by group path)
  collapsedSessionGroups: string[];
  toggleSessionGroup: (groupKey: string) => void;
  pinnedSessionIds: string[];
  togglePinnedSession: (nodeId: string) => void;
  sessionListGrouping: SessionListGrouping;
  setSessionListGrouping: (grouping: SessionListGrouping) => void;
  /** Chats that agents started are kept out of the panes and the chat list. */
  hideStartedChats: boolean;
  setHideStartedChats: (hide: boolean) => void;
  sessionReadAt: Record<string, number>;
  markSessionRead: (nodeId: string, at?: number) => void;

  // Workspace (split panes) is home; other modes are full views over it.
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  // Canvas side panel: the map of every chat, floating beside the workspace.
  canvasPanelOpen: boolean;
  setCanvasPanelOpen: (open: boolean) => void;
  canvasPanelWidth: number;
  setCanvasPanelWidth: (width: number) => void;
  // The canvas opens across the whole workspace; it can be shrunk to a side strip.
  canvasPanelWide: boolean;
  setCanvasPanelWide: (wide: boolean) => void;
  // The side panel shows the canvas map or the recorded timeline of every agent.
  sidePanelTab: SidePanelTab;
  openSidePanel: (tab: SidePanelTab) => void;
  openSessionsInFocus: (nodeIds: string[]) => void;
  focusLayout: FocusLayout;
  setFocusLayout: (layout: FocusLayout) => void;
  workspaceViews: Record<string, "chat" | "terminal" | "split">;
  setWorkspaceView: (nodeId: string, view: "chat" | "terminal" | "split") => void;
  focusedSessionIds: string[]; // Open Focus panes; new pins join this set.
  addFocusedSession: (nodeId: string) => void;
  removeFocusedSession: (nodeId: string) => void;
  // Select or add a chat without closing other Focus panes.
  openSessionInFocus: (nodeId: string) => void;
  setFocusedSessions: (nodeIds: string[]) => void;
  // Per-layout pane size ratios for resizable splitter (sum to 1)
  splitRatios: Record<string, number[]>;
  setSplitRatios: (key: string, ratios: number[]) => void;

  // Markdown viewer
  openMarkdownFiles: string[]; // absolute file paths
  addMarkdownFile: (path: string) => void;
  removeMarkdownFile: (path: string) => void;
  setMarkdownFiles: (paths: string[]) => void;

  // Diff viewer — repo whose working-tree diff is being reviewed
  diffRepoPath: string | null;
  setDiffRepoPath: (path: string | null) => void;
  // Auto-open the diff viewer when an agent finishes with uncommitted changes.
  diffAutoOpen: boolean;
  setDiffAutoOpen: (on: boolean) => void;
  // Diff viewer presentation preferences
  diffLayout: DiffLayout;
  setDiffLayout: (layout: DiffLayout) => void;
  diffWrap: boolean;
  setDiffWrap: (wrap: boolean) => void;
  diffTheme: DiffTheme;
  setDiffTheme: (theme: DiffTheme) => void;

  // Embedded browser preview
  browserUrl: string;
  setBrowserUrl: (url: string) => void;
  openBrowserUrl: (url: string, source?: BrowserOpenSource) => void;
  browserPanelOpen: boolean;
  setBrowserPanelOpen: (open: boolean) => void;
  browserPanelWidth: number;
  setBrowserPanelWidth: (width: number) => void;
  // True when the dock was opened by end-of-run URL detection, not the user.
  browserAutoOpened: boolean;
  setBrowserAutoOpened: (auto: boolean) => void;

  // Appearance
  appearanceMode: AppearanceMode;
  setAppearanceMode: (mode: AppearanceMode) => void;
  workspaceBackground: WorkspaceBackgroundId;
  setWorkspaceBackground: (background: WorkspaceBackgroundId) => void;
  focusBackdrop: FocusBackdropId;
  setFocusBackdrop: (backdrop: FocusBackdropId) => void;
  terminalTheme: TerminalThemeId;
  setTerminalTheme: (theme: TerminalThemeId) => void;
  terminalFontFamily: TerminalFontFamilyId;
  setTerminalFontFamily: (font: TerminalFontFamilyId) => void;
  terminalFontSize: number;
  setTerminalFontSize: (size: number) => void;
  launchPromptTemplates: LaunchPromptTemplate[];
  addLaunchPromptTemplate: (template: Omit<LaunchPromptTemplate, "id" | "builtIn">) => void;
  removeLaunchPromptTemplate: (id: string) => void;

  // Delete toast
  deleteSelection: string[];
  requestDeleteSessions: (ids: string[]) => void;
  deleteToast: DeleteToast | null;
  setDeleteToast: (toast: DeleteToast | null) => void;

  completionNotifications: boolean;
  setCompletionNotifications: (enabled: boolean) => void;
  agentActivityEvents: AgentActivityEvent[];
  addAgentActivityEvent: (event: Omit<AgentActivityEvent, "id" | "createdAt">) => void;
  removeAgentActivityEvent: (id: string) => void;
  clearAgentActivityEvents: () => void;

  // Canvas layout snapshots
  canvasLayoutSnapshots: CanvasLayoutSnapshot[];
  saveCanvasLayoutSnapshot: (name?: string) => void;
  restoreCanvasLayoutSnapshot: (id: string) => void;
  removeCanvasLayoutSnapshot: (id: string) => void;
}

// Load persisted UI state from localStorage
function loadPersistedUIState(): Partial<AppState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        sessionListOpen: parsed.sessionListOpen ?? true,
        pinnedSessionIds: Array.isArray(parsed.pinnedSessionIds) ? [...new Set<string>(parsed.pinnedSessionIds.filter((id: unknown) => typeof id === "string"))].slice(0, 500) : [],
        sessionListGrouping: (["status", "recent", "project"].includes(parsed.sessionListGrouping) ? parsed.sessionListGrouping : "status") as SessionListGrouping,
        hideStartedChats: parsed.hideStartedChats === true,
        canvasPanelOpen: parsed.canvasPanelOpen === true,
        sidePanelTab: (["timeline", "log"].includes(parsed.sidePanelTab) ? parsed.sidePanelTab : "canvas") as SidePanelTab,
        canvasPanelWidth: clampCanvasPanelWidth(parsed.canvasPanelWidth),
        canvasPanelWide: parsed.canvasPanelWide !== false,
        sessionReadAt: parsed.sessionReadAt && typeof parsed.sessionReadAt === "object" ? Object.fromEntries(Object.entries(parsed.sessionReadAt).filter(([, at]) => typeof at === "number" && Number.isFinite(at))) as Record<string, number> : {},
        collapsedSessionGroups: Array.isArray(parsed.collapsedSessionGroups)
          ? parsed.collapsedSessionGroups.slice(0, 100)
          : [],
        focusedSessionIds: Array.isArray(parsed.focusedSessionIds) ? [...new Set<string>(parsed.focusedSessionIds.filter((id: unknown) => typeof id === "string"))] : [],
        focusLayout: ["grid", "columns", "rows"].includes(parsed.focusLayout) ? parsed.focusLayout as FocusLayout : "grid",
        workspaceViews: parsed.workspaceViews && typeof parsed.workspaceViews === "object" ? Object.fromEntries(Object.entries(parsed.workspaceViews).filter(([, view]) => ["chat", "terminal", "split"].includes(view as string))) as AppState["workspaceViews"] : {},
        splitRatios: parsed.splitRatios ?? {},
        openMarkdownFiles: parsed.openMarkdownFiles ?? [],
        diffRepoPath: parsed.diffRepoPath ?? null,
        diffAutoOpen: parsed.diffAutoOpen ?? true,
        diffLayout: parsed.diffLayout ?? "unified",
        diffWrap: parsed.diffWrap ?? false,
        appearanceMode: ["light", "dark", "system"].includes(parsed.appearanceMode) ? parsed.appearanceMode : "system",
        diffTheme: parsed.diffTheme ?? "github-dark",
        browserUrl: parsed.browserUrl ?? "",
        // Only restore an open browser dock when there is a URL to show —
        // a bare dock restored after relaunch is noise, not a preview.
        browserPanelOpen:
          (parsed.browserPanelOpen ?? parsed.viewMode === "browser") &&
          typeof parsed.browserUrl === "string" &&
          parsed.browserUrl.length > 0,
        browserPanelWidth: clampBrowserPanelWidth(parsed.browserPanelWidth),
        workspaceBackground: isWorkspaceBackgroundId(parsed.workspaceBackground)
          ? parsed.workspaceBackground
          : DEFAULT_APPEARANCE.workspaceBackground,
        focusBackdrop: isFocusBackdropId(parsed.focusBackdrop)
          ? parsed.focusBackdrop
          : DEFAULT_APPEARANCE.focusBackdrop,
        terminalTheme: isTerminalThemeId(parsed.terminalTheme)
          ? parsed.terminalTheme
          : DEFAULT_APPEARANCE.terminalTheme,
        terminalFontFamily: isTerminalFontFamilyId(parsed.terminalFontFamily)
          ? parsed.terminalFontFamily
          : DEFAULT_APPEARANCE.terminalFontFamily,
        terminalFontSize: clampTerminalFontSize(parsed.terminalFontSize),
        activityLastSeenAt:
          typeof parsed.activityLastSeenAt === "number"
            ? parsed.activityLastSeenAt
            : 0,
        completionNotifications: parsed.completionNotifications !== false,
        agentActivityEvents: Array.isArray(parsed.agentActivityEvents)
          ? parsed.agentActivityEvents.filter((event: AgentActivityEvent) => event.status === "idle").slice(0, 50)
          : [],
        launchPromptTemplates: Array.isArray(parsed.launchPromptTemplates)
          ? [
              ...DEFAULT_LAUNCH_PROMPT_TEMPLATES,
              ...parsed.launchPromptTemplates
                .filter((template: LaunchPromptTemplate) => !template.builtIn)
                .slice(0, 20),
            ]
          : DEFAULT_LAUNCH_PROMPT_TEMPLATES,
        canvasLayoutSnapshots: Array.isArray(parsed.canvasLayoutSnapshots)
          ? parsed.canvasLayoutSnapshots.slice(0, 8)
          : [],
        recentWorkingDirectories: Array.isArray(parsed.recentWorkingDirectories)
          ? parsed.recentWorkingDirectories
              .filter((directory: unknown): directory is string =>
                typeof directory === "string" && directory.trim().length > 0
              )
              .slice(0, 5)
          : [],
        agentSetups: { claude: cleanAgentSetup(parsed.agentSetups?.claude), codex: cleanAgentSetup(parsed.agentSetups?.codex) },
        lastChatAgent: (parsed.lastChatAgent === "codex" || parsed.lastChatAgent === "gemini" ? parsed.lastChatAgent : "claude") as LaunchAgentId,
      };
    }
  } catch {
    // Corrupted localStorage — ignore
  }
  return {};
}

const DEFAULT_BROWSER_PANEL_WIDTH = 720;
const MIN_BROWSER_PANEL_WIDTH = 360;
const MAX_BROWSER_PANEL_WIDTH = 1100;

function clampBrowserPanelWidth(width: unknown): number {
  if (typeof width !== "number" || !Number.isFinite(width)) {
    return DEFAULT_BROWSER_PANEL_WIDTH;
  }
  return Math.min(MAX_BROWSER_PANEL_WIDTH, Math.max(MIN_BROWSER_PANEL_WIDTH, Math.round(width)));
}

const DEFAULT_CANVAS_PANEL_WIDTH = 460;
export const MIN_CANVAS_PANEL_WIDTH = 320;
export const MAX_CANVAS_PANEL_WIDTH = 960;
function clampCanvasPanelWidth(width: unknown): number {
  if (typeof width !== "number" || !Number.isFinite(width)) return DEFAULT_CANVAS_PANEL_WIDTH;
  return Math.min(MAX_CANVAS_PANEL_WIDTH, Math.max(MIN_CANVAS_PANEL_WIDTH, Math.round(width)));
}

const persisted = loadPersistedUIState();

export const useStore = create<AppState>((set) => ({
  // Config
  launchCwd: "",
  agentSetups: persisted.agentSetups ?? {},
  lastChatAgent: persisted.lastChatAgent ?? "claude",
  focusPickerOpen: false,
  setFocusPickerOpen: (open) => set({ focusPickerOpen: open }),
  rememberAgentSetup: (agent, setup) => set(state => {
    const next = { ...state.agentSetups[agent], ...cleanAgentSetup(setup) };
    if (JSON.stringify(next) === JSON.stringify(state.agentSetups[agent])) return state;
    return {agentSetups:{...state.agentSetups,[agent]:next}};
  }),
  editorRoot: "",
  editorOpen: false,
  openEditor: (root) => set({editorRoot:root,editorOpen:true,browserPanelOpen:false,browserPanelWidth:560}),
  setEditorOpen: (open) => set({editorOpen:open}),
  setLaunchCwd: (cwd) => set({ launchCwd: cwd }),
  recentWorkingDirectories: persisted.recentWorkingDirectories ?? [],
  rememberWorkingDirectory: (cwd) =>
    set((state) => {
      const directory = cwd.trim();
      if (!directory) return state;
      return {
        recentWorkingDirectories: [
          directory,
          ...state.recentWorkingDirectories.filter((item) => item !== directory),
        ].slice(0, 5),
      };
    }),

  // Agents
  agents: [],
  setAgents: (agents) => set({ agents }),

  // Sessions
  sessions: new Map(),
  addSession: (nodeId, session) =>
    set((state) => {
      const newSessions = new Map(state.sessions);
      newSessions.set(nodeId, session);
      return { sessions: newSessions };
    }),
  updateSession: (nodeId, updates) =>
    set((state) => {
      const newSessions = new Map(state.sessions);
      const session = newSessions.get(nodeId);
      if (session) {
        newSessions.set(nodeId, { ...session, ...updates });
      }
      return { sessions: newSessions };
    }),
  removeSession: (nodeId) =>
    set((state) => {
      const newSessions = new Map(state.sessions);
      newSessions.delete(nodeId);
      return { sessions: newSessions };
    }),

  // Canvas
  nodes: [],
  setNodes: (nodes) => set({ nodes }),
  addNode: (node) => set((state) => ({ nodes: [...state.nodes, node] })),
  updateNode: (nodeId, updates) =>
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId ? { ...n, ...updates } : n
      ),
    })),
  removeNode: (nodeId) =>
    set((state) => ({
      nodes: state.nodes.filter((n) => n.id !== nodeId),
    })),

  // UI State
  selectedNodeId: null,
  setSelectedNodeId: (id) => set({ selectedNodeId: id }),
  sidebarOpen: false,
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  addAgentModalOpen: false,
  setAddAgentModalOpen: (open) => set({ addAgentModalOpen: open }),
  newSessionModalOpen: false,
  setNewSessionModalOpen: (open) => set({ newSessionModalOpen: open }),
  newSessionForNodeId: null,
  setNewSessionForNodeId: (nodeId) => set({ newSessionForNodeId: nodeId }),
  newSessionInitialPrompt: "",
  launchingAgents: [],
  agentLaunchError: null,
  setNewSessionInitialPrompt: (prompt) => set({ newSessionInitialPrompt: prompt }),
  todosPanelOpen: false,
  setTodosPanelOpen: (open) => set({ todosPanelOpen: open }),
  commandPaletteOpen: false,
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  activityCenterOpen: false,
  setActivityCenterOpen: (open) =>
    set(
      open
        ? { activityCenterOpen: true, activityLastSeenAt: Date.now() }
        : { activityCenterOpen: false },
    ),
  activityLastSeenAt: (persisted.activityLastSeenAt as number) ?? 0,

  // Session List Panel
  sessionListOpen: persisted.sessionListOpen ?? true,
  setSessionListOpen: (open) => set({ sessionListOpen: open }),
  pinnedSessionIds: persisted.pinnedSessionIds ?? [],
  togglePinnedSession: (nodeId) => set((state) => {
    if (!state.sessions.has(nodeId)) return {};
    if (state.pinnedSessionIds.includes(nodeId)) return { pinnedSessionIds: state.pinnedSessionIds.filter(id => id !== nodeId) };
    return {
      pinnedSessionIds: [...state.pinnedSessionIds, nodeId],
      focusedSessionIds: [...new Set([...state.focusedSessionIds, nodeId])],
      selectedNodeId: state.viewMode === "focus" ? nodeId : state.selectedNodeId,
      // Keep a newly added fourth/fifth chat visible instead of off-screen.
      focusLayout: "grid",
    };
  }),
  sessionListGrouping: persisted.sessionListGrouping ?? "status",
  setSessionListGrouping: (sessionListGrouping) => set({ sessionListGrouping }),
  hideStartedChats: persisted.hideStartedChats ?? false,
  setHideStartedChats: (hideStartedChats) => set({ hideStartedChats }),
  sessionReadAt: persisted.sessionReadAt ?? {},
  markSessionRead: (nodeId, at = Date.now()) => set((state) => at <= (state.sessionReadAt[nodeId] || 0) ? {} : ({ sessionReadAt: { ...state.sessionReadAt, [nodeId]: at } })),
  statusFilter: "all",
  setStatusFilter: (filter) => set({ statusFilter: filter }),
  searchQuery: "",
  setSearchQuery: (query) => set({ searchQuery: query }),
  collapsedSessionGroups: (persisted.collapsedSessionGroups as string[]) ?? [],
  toggleSessionGroup: (groupKey) =>
    set((state) => ({
      collapsedSessionGroups: state.collapsedSessionGroups.includes(groupKey)
        ? state.collapsedSessionGroups.filter((key) => key !== groupKey)
        : [...state.collapsedSessionGroups, groupKey],
    })),

  // The workspace is home on every launch, with the panes that were open.
  viewMode: "focus",
  // The browser can sit beside the workspace or the native Research view.
  // Other modes close it so an old page does not reappear later.
  setViewMode: (requested) =>
    set((state) => {
      const mode: ViewMode = requested === "canvas" ? "focus" : requested;
      return {
        viewMode: mode,
        ...(mode === "focus" && state.viewMode !== "focus" ? {
          focusedSessionIds: [...new Set([...state.focusedSessionIds, ...state.pinnedSessionIds])].filter(id => state.sessions.has(id)),
        } : {}),
        browserPanelOpen:
          mode === "focus" || mode === "research"
            ? state.browserPanelOpen
            : false,
      };
    }),
  canvasPanelOpen: persisted.canvasPanelOpen ?? false,
  setCanvasPanelOpen: (open) => set({ canvasPanelOpen: open }),
  canvasPanelWidth: clampCanvasPanelWidth(persisted.canvasPanelWidth),
  setCanvasPanelWidth: (width) => set({ canvasPanelWidth: clampCanvasPanelWidth(width) }),
  canvasPanelWide: persisted.canvasPanelWide ?? true,
  setCanvasPanelWide: (wide) => set({ canvasPanelWide: wide }),
  sidePanelTab: persisted.sidePanelTab ?? "canvas",
  openSidePanel: (tab) => set({ sidePanelTab: tab, canvasPanelOpen: true }),
  focusLayout: persisted.focusLayout ?? "grid",
  setFocusLayout: (layout) => set({ focusLayout: layout }),
  workspaceViews: persisted.workspaceViews ?? {},
  setWorkspaceView: (nodeId, view) => set((state) => ({ workspaceViews: { ...state.workspaceViews, [nodeId]: view } })),
  openSessionsInFocus: (nodeIds) => set((state) => {
    const ids = [...new Set([...nodeIds, ...(state.viewMode === "focus" ? [] : state.pinnedSessionIds)])].filter((id) => state.sessions.has(id));
    return ids.length ? { focusedSessionIds: ids, selectedNodeId: ids[0], sidebarOpen: false, viewMode: "focus" } : {};
  }),
  focusedSessionIds: persisted.focusedSessionIds ?? [],
  addFocusedSession: (nodeId) =>
    set((state) => ({
      focusedSessionIds: state.focusedSessionIds.includes(nodeId)
        ? state.focusedSessionIds
        : [...state.focusedSessionIds, nodeId],
    })),
  removeFocusedSession: (nodeId) =>
    set((state) => ({
      focusedSessionIds: state.focusedSessionIds.filter((id) => id !== nodeId),
    })),
  openSessionInFocus: (nodeId) =>
    set((state) => ({
      selectedNodeId: nodeId,
      sidebarOpen: false,
      focusedSessionIds: [...new Set([...state.focusedSessionIds, ...(state.viewMode === "focus" ? [] : state.pinnedSessionIds), nodeId])].filter(id => state.sessions.has(id)),
      viewMode: "focus",
    })),
  setFocusedSessions: (nodeIds) =>
    set({ focusedSessionIds: [...new Set(nodeIds)] }),

  splitRatios: (persisted.splitRatios as Record<string, number[]>) ?? {},
  setSplitRatios: (key, ratios) =>
    set((state) => ({
      splitRatios: { ...state.splitRatios, [key]: ratios },
    })),

  // Markdown viewer
  openMarkdownFiles: (persisted.openMarkdownFiles as string[]) ?? [],
  addMarkdownFile: (path) =>
    set((state) => ({
      openMarkdownFiles: state.openMarkdownFiles.includes(path)
        ? state.openMarkdownFiles
        : [...state.openMarkdownFiles, path],
    })),
  removeMarkdownFile: (path) =>
    set((state) => ({
      openMarkdownFiles: state.openMarkdownFiles.filter((p) => p !== path),
    })),
  setMarkdownFiles: (paths) => set({ openMarkdownFiles: paths }),

  // Diff viewer
  diffRepoPath: (persisted.diffRepoPath as string | null) ?? null,
  setDiffRepoPath: (path) => set({ diffRepoPath: path }),
  diffAutoOpen: (persisted.diffAutoOpen as boolean) ?? true,
  setDiffAutoOpen: (on) => set({ diffAutoOpen: on }),
  diffLayout: (persisted.diffLayout as DiffLayout) ?? "unified",
  setDiffLayout: (layout) => set({ diffLayout: layout }),
  diffWrap: (persisted.diffWrap as boolean) ?? false,
  setDiffWrap: (wrap) => set({ diffWrap: wrap }),
  diffTheme: (persisted.diffTheme as DiffTheme) ?? "github-dark",
  setDiffTheme: (theme) => set({ diffTheme: theme }),

  // Embedded browser preview
  browserUrl: (persisted.browserUrl as string) ?? "",
  setBrowserUrl: (url) => set({ browserUrl: url }),
  openBrowserUrl: (url, source = "manual") => set({
    browserUrl: url,
    browserPanelOpen: true,
    browserAutoOpened: source === "chat-auto",
    editorOpen: false,
  }),
  browserPanelOpen: (persisted.browserPanelOpen as boolean) ?? false,
  setBrowserPanelOpen: (open) => set(state => ({ browserPanelOpen: open, editorOpen: open ? false : state.editorOpen })),
  browserPanelWidth: clampBrowserPanelWidth(persisted.browserPanelWidth),
  setBrowserPanelWidth: (width) => set({ browserPanelWidth: clampBrowserPanelWidth(width) }),
  browserAutoOpened: false,
  setBrowserAutoOpened: (auto) => set({ browserAutoOpened: auto }),

  // Appearance
  appearanceMode: (persisted.appearanceMode as AppearanceMode) ?? "system",
  setAppearanceMode: (mode) => set({ appearanceMode: mode }),
  workspaceBackground:
    (persisted.workspaceBackground as WorkspaceBackgroundId) ??
    DEFAULT_APPEARANCE.workspaceBackground,
  setWorkspaceBackground: (background) => set({ workspaceBackground: background }),
  focusBackdrop: (persisted.focusBackdrop as FocusBackdropId) ?? DEFAULT_APPEARANCE.focusBackdrop,
  setFocusBackdrop: (backdrop) => set({ focusBackdrop: backdrop }),
  terminalTheme:
    (persisted.terminalTheme as TerminalThemeId) ?? DEFAULT_APPEARANCE.terminalTheme,
  setTerminalTheme: (theme) => set({ terminalTheme: theme }),
  terminalFontFamily:
    (persisted.terminalFontFamily as TerminalFontFamilyId) ??
    DEFAULT_APPEARANCE.terminalFontFamily,
  setTerminalFontFamily: (font) => set({ terminalFontFamily: font }),
  terminalFontSize:
    (persisted.terminalFontSize as number) ?? DEFAULT_APPEARANCE.terminalFontSize,
  setTerminalFontSize: (size) => set({ terminalFontSize: clampTerminalFontSize(size) }),
  launchPromptTemplates:
    (persisted.launchPromptTemplates as LaunchPromptTemplate[] | undefined) ??
    DEFAULT_LAUNCH_PROMPT_TEMPLATES,
  addLaunchPromptTemplate: (template) =>
    set((state) => ({
      launchPromptTemplates: [
        ...DEFAULT_LAUNCH_PROMPT_TEMPLATES,
        ...state.launchPromptTemplates.filter((item) => !item.builtIn),
        {
          ...template,
          id: `prompt-${Date.now()}`,
          builtIn: false,
        },
      ].slice(0, DEFAULT_LAUNCH_PROMPT_TEMPLATES.length + 20),
    })),
  removeLaunchPromptTemplate: (id) =>
    set((state) => ({
      launchPromptTemplates: [
        ...DEFAULT_LAUNCH_PROMPT_TEMPLATES,
        ...state.launchPromptTemplates.filter((item) => !item.builtIn && item.id !== id),
      ],
    })),

  // Delete toast
  deleteSelection: [],
  requestDeleteSessions: (ids) => set({ deleteSelection: [...new Set(ids)] }),
  deleteToast: null,
  setDeleteToast: (toast) => set((state) => { if (state.deleteToast) clearTimeout(state.deleteToast.timeout); return { deleteToast: toast }; }),

  completionNotifications: persisted.completionNotifications ?? true,
  setCompletionNotifications: (enabled) => set({ completionNotifications: enabled }),
  agentActivityEvents:
    (persisted.agentActivityEvents as AgentActivityEvent[] | undefined) ?? [],
  addAgentActivityEvent: (event) =>
    set((state) => ({
      agentActivityEvents: [
        {
          ...event,
          id: `${event.nodeId}-${event.status}-${Date.now()}`,
          createdAt: Date.now(),
        },
        ...state.agentActivityEvents,
      ].slice(0, 50),
    })),
  removeAgentActivityEvent: (id) =>
    set((state) => ({
      agentActivityEvents: state.agentActivityEvents.filter((event) => event.id !== id),
    })),
  clearAgentActivityEvents: () => set({ agentActivityEvents: [], activityLastSeenAt: Date.now() }),

  // Canvas layout snapshots
  canvasLayoutSnapshots:
    (persisted.canvasLayoutSnapshots as CanvasLayoutSnapshot[] | undefined) ?? [],
  saveCanvasLayoutSnapshot: (name) =>
    set((state) => {
      const positions: CanvasLayoutSnapshot["positions"] = {};
      for (const node of state.nodes) {
        if (node.type !== "agent") continue;
        positions[node.id] = { x: node.position.x, y: node.position.y };
      }
      if (Object.keys(positions).length === 0) return state;

      const snapshot: CanvasLayoutSnapshot = {
        id: `layout-${Date.now()}`,
        name: name || `Layout ${new Date().toLocaleTimeString()}`,
        createdAt: Date.now(),
        positions,
      };

      return {
        canvasLayoutSnapshots: [snapshot, ...state.canvasLayoutSnapshots].slice(0, 8),
      };
    }),
  restoreCanvasLayoutSnapshot: (id) =>
    set((state) => {
      const snapshot = state.canvasLayoutSnapshots.find((layout) => layout.id === id);
      if (!snapshot) return state;
      return {
        nodes: state.nodes.map((node) => {
          const position = snapshot.positions[node.id];
          return position ? { ...node, position } : node;
        }),
      };
    }),
  removeCanvasLayoutSnapshot: (id) =>
    set((state) => ({
      canvasLayoutSnapshots: state.canvasLayoutSnapshots.filter((layout) => layout.id !== id),
    })),
}));

// Auto-persist UI state to localStorage on change
useStore.subscribe((state) => {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        sessionListOpen: state.sessionListOpen,
        pinnedSessionIds: state.pinnedSessionIds,
        sessionListGrouping: state.sessionListGrouping,
        hideStartedChats: state.hideStartedChats,
        canvasPanelOpen: state.canvasPanelOpen,
        sidePanelTab: state.sidePanelTab,
        canvasPanelWidth: state.canvasPanelWidth,
        canvasPanelWide: state.canvasPanelWide,
        sessionReadAt: state.sessionReadAt,
        collapsedSessionGroups: state.collapsedSessionGroups,
        focusedSessionIds: state.focusedSessionIds,
        focusLayout: state.focusLayout,
        workspaceViews: state.workspaceViews,
        splitRatios: state.splitRatios,
        openMarkdownFiles: state.openMarkdownFiles,
        diffRepoPath: state.diffRepoPath,
        diffAutoOpen: state.diffAutoOpen,
        diffLayout: state.diffLayout,
        diffWrap: state.diffWrap,
        diffTheme: state.diffTheme,
        browserUrl: state.browserUrl,
        browserPanelOpen: state.browserPanelOpen,
        browserPanelWidth: state.browserPanelWidth,
        appearanceMode: state.appearanceMode,
        workspaceBackground: state.workspaceBackground,
        focusBackdrop: state.focusBackdrop,
        terminalTheme: state.terminalTheme,
        terminalFontFamily: state.terminalFontFamily,
        terminalFontSize: state.terminalFontSize,
        activityLastSeenAt: state.activityLastSeenAt,
        completionNotifications: state.completionNotifications,
        agentActivityEvents: state.agentActivityEvents,
        launchPromptTemplates: state.launchPromptTemplates.filter((template) => !template.builtIn),
        canvasLayoutSnapshots: state.canvasLayoutSnapshots,
        recentWorkingDirectories: state.recentWorkingDirectories,
        agentSetups: state.agentSetups,
        lastChatAgent: state.lastChatAgent,
      })
    );
  } catch {
    // localStorage full or unavailable — ignore
  }
});
