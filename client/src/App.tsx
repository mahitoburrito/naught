import { CodeEditorPanel } from "./components/CodeEditorPanel";
import { NativeMultiplayer } from "./components/NativeMultiplayer";
import { NativeSyncNotice } from "./components/NativeSyncNotice";
import { MultiplayerNode, MultiplayerCanvasNavigation, canvasNodesForArea, saveMultiplayerLayout, useMultiplayerUI } from "./components/MultiplayerCanvas";
import { DeleteSessionsDialog } from "./components/DeleteSessionsDialog";
import { useApplyColorScheme, useColorScheme } from "./theme/useColorScheme";
import { useEffect, useCallback, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ReactFlow,
  useNodesState,
  ReactFlowProvider,
  NodeChange,
  applyNodeChanges,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useStore, type AgentSession } from "./stores/useStore";
import { getWorkspaceBackground } from "./theme/appearance";
import { AgentNode } from "./components/AgentNode/index";
import { CategoryNode } from "./components/CategoryNode";
import { Sidebar } from "./components/Sidebar";
import { SessionListPanel } from "./components/SessionListPanel";
import { FocusMode } from "./components/FocusMode";
import { MarkdownView } from "./components/MarkdownView";
import { DiffView } from "./components/DiffView";
import { BrowserView } from "./components/BrowserView";
import { ResearchView } from "./components/ResearchView";
import { NewSessionModal } from "./components/NewSessionModal";
import { Header } from "./components/Header";
import { UndoDeleteToast } from "./components/UndoDeleteToast";
import { AgentActivityCenter } from "./components/AgentActivityCenter";
import { CommandPalette } from "./components/CommandPalette";
import { FocusPicker } from "./components/FocusPicker";
import { getAgentAccentColor } from "./components/AgentIcon";
import { PRBEPanel } from "./components/PRBEPanel";
import { PRBEInteractionDialog } from "./components/PRBEInteractionDialog";
import { usePRBEIPC } from "./hooks/usePRBEIPC";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useAgentShortcuts } from "./hooks/useAgentShortcuts";
import { AgentLaunchStatus } from "./components/QuickAgentButtons";
import { sendToTeamLog } from "./utils/teamLog";
import { newAgentShortcutLabel, openNewAgentDialog } from "./utils/agentLauncher";
import { useDesktopNotifications } from "./hooks/useDesktopNotifications";
import { destroyCachedTerminal } from "./components/Terminal";
import { SidePanel } from "./components/SidePanel";

const nodeTypes = {
  multiplayer: MultiplayerNode,
  agent: AgentNode,
  category: CategoryNode,
};

// Remember the last repo we auto-opened so a single finish event doesn't keep
// re-triggering while the user is already looking at that repo's diff.
let lastAutoOpenedRepo: string | null = null;

// When an agent finishes, surface the diff viewer if its repo has uncommitted
// changes — but never yank the user out of a view they deliberately opened.
async function maybeAutoOpenDiff(repo: string | undefined) {
  if (!repo) return;
  const {
    diffAutoOpen,
    viewMode,
    setDiffRepoPath,
    setViewMode,
  } = useStore.getState();

  if (!diffAutoOpen) return;
  // Never pull someone out of a chat they are reading: only surface the diff
  // from an empty workspace, and respect markdown/diff/research views.
  if (viewMode !== "focus" || useStore.getState().focusedSessionIds.length > 0) return;
  // Already showing this repo — don't re-trigger.
  if (lastAutoOpenedRepo === repo) return;

  try {
    const res = await fetch(`/api/diff/files?path=${encodeURIComponent(repo)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.error || !Array.isArray(data.files) || data.files.length === 0) return;

    // Re-check the view in case the user navigated during the fetch.
    if (useStore.getState().viewMode !== "focus" || useStore.getState().focusedSessionIds.length > 0) return;
    lastAutoOpenedRepo = repo;
    setDiffRepoPath(repo);
    setViewMode("diff");
  } catch {
    // Network/path error — silently skip auto-open.
  }
}

/**
 * A chat an agent just started opens as a pane beside the chat that asked for
 * it. With started chats hidden it still joins, and shows once they are shown.
 */
function openStartedChat(sessionData: any) {
  const state = useStore.getState();
  if (!sessionData?.parentSessionId || !state.sessions.has(sessionData.nodeId) || state.focusedSessionIds.includes(sessionData.nodeId)) return;
  if (!state.focusedSessionIds.some(id => state.sessions.get(id)?.sessionId === sessionData.parentSessionId)) return;
  state.setWorkspaceView(sessionData.nodeId, /claude|codex/i.test(sessionData.agentId) ? "chat" : "terminal");
  state.setFocusedSessions([...state.focusedSessionIds, sessionData.nodeId]);
}

function restoreServerSessionToCanvas(sessionData: any) {
  if (!sessionData?.nodeId || !sessionData?.sessionId) return;

  const {
    sessions,
    nodes,
    agents,
    addSession,
    addNode,
  } = useStore.getState();

  if (sessions.has(sessionData.nodeId)) return;

  const agent = agents.find((item) => item.id === sessionData.agentId);
  const color = getAgentAccentColor(
    sessionData.agentId,
    sessionData.customColor || agent?.color,
  );
  const restoredSession: AgentSession = {
    id: sessionData.nodeId,
    sessionId: sessionData.sessionId,
    agentId: sessionData.agentId,
    agentName: sessionData.agentName,
    command: sessionData.command,
    color,
    createdAt: sessionData.createdAt,
    lastActivityAt: sessionData.lastActivityAt,
    cwd: sessionData.cwd,
    originalCwd: sessionData.originalCwd,
    gitBranch: sessionData.gitBranch,
    status: sessionData.status || "idle",
    customName: sessionData.customName,
    customColor: sessionData.customColor,
    notes: sessionData.notes,
    isRestored: sessionData.isRestored,
    ticketId: sessionData.ticketId,
    ticketTitle: sessionData.ticketTitle,
    worktreePaths: sessionData.worktreePaths,
    launchCheckpoint: sessionData.launchCheckpoint,
    changeSummary: sessionData.changeSummary,
    parentSessionId: sessionData.parentSessionId,
    spawnRequest: sessionData.spawnRequest,
  };

  addSession(sessionData.nodeId, restoredSession);

  if (nodes.some((node) => node.id === sessionData.nodeId)) return;
  const index = nodes.length;
  addNode({
    id: sessionData.nodeId,
    type: "agent",
    position: {
      x: 120 + (index % 5) * 240,
      y: 120 + Math.floor(index / 5) * 160,
    },
    data: {
      label: sessionData.customName || sessionData.agentName,
      agentId: sessionData.agentId,
      color,
      icon: agent?.icon || "cpu",
      sessionId: sessionData.sessionId,
    },
  });
}

function AppContent() {
  const {
    nodes: storeNodes,
    setNodes: setStoreNodes,
    setAgents,
    setLaunchCwd,
    updateSession,
    agents,
    addAgentModalOpen,
    setAddAgentModalOpen,
    newSessionModalOpen,
    setNewSessionModalOpen,
    newSessionForNodeId,
    setNewSessionForNodeId,
    sessions,
    viewMode,
    browserPanelOpen,
    editorOpen,
    browserPanelWidth,
    canvasPanelOpen,
    sidePanelTab,
  } = useStore();

  const [nodes, setNodes, onNodesChange] = useNodesState(storeNodes);
  const multiplayerArea = useMultiplayerUI(state => state.area);
  const multiplayerName = useMultiplayerUI(state => state.name);
  const showSharedCanvas = !!multiplayerName && multiplayerArea === "shared";
  const canvasNodes = useMemo(() => canvasNodesForArea(nodes, multiplayerArea, !!multiplayerName, sessions), [nodes, multiplayerArea, multiplayerName, sessions]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // The canvas is one neutral pane of glass. It should never turn into an
  // opaque theme-colored sheet that hides the macOS window below it.
  const colorScheme = useColorScheme();
  const workspace = getWorkspaceBackground(colorScheme === "light" ? "paper" : "graphite");
  const canvasAtmosphere =
    "linear-gradient(180deg, oklch(98% 0.004 255 / 0.025), oklch(10% 0.006 255 / 0.07))";
  const positionUpdateTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasRestoredRef = useRef(false);
  const browserDockOpen = browserPanelOpen || editorOpen;

  // Initialize PRBE IPC listeners
  usePRBEIPC();

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.isElectron) return;

    const updateFullscreen = (value: boolean) => setIsFullscreen(Boolean(value));
    api.on("window:fullscreen-changed", updateFullscreen);
    void api.invoke("window:is-fullscreen").then(updateFullscreen).catch(() => {});

    return () => api.removeAllListeners("window:fullscreen-changed");
  }, []);

  // Initialize keyboard shortcuts
  useKeyboardShortcuts();
  useAgentShortcuts();

  // Record session status changes for the quiet header activity bell.
  useDesktopNotifications();

  // Sync nodes with store
  useEffect(() => {
    setStoreNodes(nodes);
  }, [nodes, setStoreNodes]);

  useEffect(() => {
    if (storeNodes.length > 0 || hasRestoredRef.current) {
      setNodes(storeNodes);
    }
  }, [storeNodes, setNodes]);

  // Fetch config, agents, and restore state on mount
  useEffect(() => {
    fetch("/api/config")
      .then((res) => res.json())
      .then((config) => setLaunchCwd(config.launchCwd))
      .catch(console.error);

    fetch("/api/agents")
      .then((res) => res.json())
      .then((agents) => setAgents(agents))
      .catch(console.error);
  }, [setAgents, setLaunchCwd]);

  // Decisions an agent wrote down reach the team without the Log being open.
  // Nothing is sent unless the person is signed in to a team.
  useEffect(() => {
    const interval = setInterval(() => { void sendToTeamLog(); }, 60_000);
    return () => clearInterval(interval);
  }, []);

  // Poll for status updates every second to catch any missed WebSocket messages
  useEffect(() => {
    const pollStatus = async () => {
      try {
        const res = await fetch("/api/sessions");
        if (res.ok) {
          const sessionsData = await res.json();
          const currentSessions = useStore.getState().sessions;
          const serverNodeIds = new Set(
            sessionsData
              .map((sessionData: any) => sessionData.nodeId)
              .filter((nodeId: unknown): nodeId is string => typeof nodeId === "string"),
          );

          if (hasRestoredRef.current) {
            for (const [nodeId, session] of currentSessions) {
              if (serverNodeIds.has(nodeId)) continue;

              const state = useStore.getState();
              destroyCachedTerminal(session.sessionId);
              state.removeSession(nodeId);
              state.removeNode(nodeId);
              if (state.selectedNodeId === nodeId) {
                state.setSelectedNodeId(null);
                state.setSidebarOpen(false);
              }
            }
          }

          for (const sessionData of sessionsData) {
            if (sessionData.nodeId && sessionData.status) {
              const existing = currentSessions.get(sessionData.nodeId);
              if (!existing && hasRestoredRef.current) {
                restoreServerSessionToCanvas(sessionData);
                openStartedChat(sessionData);
                continue;
              }
              if (existing) {
                const sessionUpdates: Partial<AgentSession> = {};
                if (existing.status !== sessionData.status) {
                  sessionUpdates.status = sessionData.status;
                  console.log(`[poll] Updating ${sessionData.nodeId} status: ${existing.status} -> ${sessionData.status}`);
                }
                if (existing.customName !== sessionData.customName) {
                  sessionUpdates.customName = sessionData.customName;
                  const title = sessionData.customName || existing.agentName;
                  const node = useStore.getState().nodes.find((item) => item.id === sessionData.nodeId);
                  if (node) {
                    useStore.getState().updateNode(sessionData.nodeId, {
                      data: { ...node.data, label: title },
                    });
                  }
                }
                if (existing.lastActivityAt !== sessionData.lastActivityAt) {
                  sessionUpdates.lastActivityAt = sessionData.lastActivityAt;
                }
                if (existing.parentSessionId !== sessionData.parentSessionId) {
                  sessionUpdates.parentSessionId = sessionData.parentSessionId;
                  // Seen a moment before its starter was recorded: it is still a chat just started.
                  if (!existing.parentSessionId && Date.now() - Date.parse(existing.createdAt) < 60_000) openStartedChat(sessionData);
                }
                if (existing.spawnRequest?.id !== sessionData.spawnRequest?.id) sessionUpdates.spawnRequest = sessionData.spawnRequest;

                if (Object.keys(sessionUpdates).length > 0) {
                  updateSession(sessionData.nodeId, sessionUpdates);
                }

                if (existing.status !== sessionData.status) {
                // An agent just finished working (active -> idle). If its repo
                // has uncommitted changes, surface the diff viewer automatically.
                const wasActive =
                  existing.status === "running" || existing.status === "tool_calling";
                if (wasActive && sessionData.status === "idle") {
                  maybeAutoOpenDiff(existing.originalCwd || existing.cwd);
                }
                }
              }
            }
          }
        }
      } catch (e) {
        // Ignore errors
      }
    };

    // Poll immediately and then every second
    pollStatus();
    const interval = setInterval(pollStatus, 1000);
    return () => clearInterval(interval);
  }, [updateSession]);

  // Drain markdown-open requests queued by local tools (POST /api/files/open-markdown).
  // The server can't push to this window, so this polls like the status loop above.
  useEffect(() => {
    const drainMarkdownOpens = async () => {
      try {
        const res = await fetch("/api/files/open-markdown/pending");
        if (!res.ok) return;
        const data = await res.json();
        if (!Array.isArray(data.pending) || data.pending.length === 0) return;
        const store = useStore.getState();
        for (const item of data.pending) {
          if (item && typeof item.path === "string") store.addMarkdownFile(item.path);
        }
        store.setViewMode("markdown");
      } catch (e) {
        // Ignore errors
      }
    };

    drainMarkdownOpens();
    const interval = setInterval(drainMarkdownOpens, 1000);
    return () => clearInterval(interval);
  }, []);

  // Poll repo change summaries so each agent card can show a source-control badge.
  useEffect(() => {
    const pollChangeSummaries = async () => {
      const currentSessions = useStore.getState().sessions;
      if (currentSessions.size === 0) return;

      try {
        const res = await fetch("/api/sessions/changes");
        if (!res.ok) return;
        const data = await res.json();
        if (!Array.isArray(data.summaries)) return;

        const summariesByNode = new Map<string, any>(
          data.summaries.map((summary: any) => [summary.nodeId, summary]),
        );
        for (const [nodeId, session] of currentSessions) {
          const nextSummary = summariesByNode.get(nodeId);
          const currentCount = session.changeSummary?.changedFileCount ?? 0;
          const nextCount = nextSummary?.changedFileCount ?? 0;
          const currentShape = `${currentCount}:${session.changeSummary?.added ?? 0}:${session.changeSummary?.removed ?? 0}`;
          const nextShape = `${nextCount}:${nextSummary?.added ?? 0}:${nextSummary?.removed ?? 0}`;

          if (currentShape !== nextShape || session.changeSummary?.repoRoot !== nextSummary?.repoRoot) {
            updateSession(nodeId, { changeSummary: nextSummary });
          }
        }
      } catch {
        // Ignore transient git/server errors.
      }
    };

    pollChangeSummaries();
    const interval = setInterval(pollChangeSummaries, 5000);
    return () => clearInterval(interval);
  }, [sessions.size, updateSession]);

  // Once the user leaves the diff view, clear the auto-open guard so a later
  // agent finish on the same repo can surface the diff again.
  useEffect(() => {
    if (viewMode !== "diff") {
      lastAutoOpenedRepo = null;
    }
  }, [viewMode]);

  // Restore sessions and categories after agents are loaded
  useEffect(() => {
    if (agents.length === 0 || hasRestoredRef.current) return;

    Promise.all([
      fetch("/api/sessions").then((res) => res.json()),
      fetch("/api/state").then((res) => res.json()),
      fetch("/api/categories").then((res) => res.json()),
    ])
      .then(([sessions, { nodes: savedNodes }, categories]) => {
        const restoredNodes: any[] = [];

        // Restore categories first (they should be behind agents)
        categories.forEach((cat: any) => {
          restoredNodes.push({
            id: cat.id,
            type: "category",
            position: cat.position,
            style: { width: cat.width, height: cat.height },
            data: {
              label: cat.label,
              color: cat.color,
            },
            zIndex: -1, // Behind agent nodes
          });
        });

        // Restore agent sessions
        const { addSession: storeAddSession, setNodes: storeSetNodes } = useStore.getState();

        sessions.forEach((session: any, index: number) => {
          const saved = savedNodes?.find((n: any) => n.sessionId === session.sessionId);
          const agent = agents.find((a) => a.id === session.agentId);
          const position = saved?.position?.x
            ? saved.position
            : {
                x: 100 + (index % 5) * 220,
                y: 100 + Math.floor(index / 5) * 150,
              };

          storeAddSession(session.nodeId, {
            id: session.nodeId,
            sessionId: session.sessionId,
            agentId: session.agentId,
            agentName: session.agentName,
            command: session.command,
            color: getAgentAccentColor(session.agentId, session.customColor || agent?.color),
            createdAt: session.createdAt,
            lastActivityAt: session.lastActivityAt,
            cwd: session.cwd,
            originalCwd: session.originalCwd,
            gitBranch: session.gitBranch,
            status: session.status || "idle",
            customName: session.customName,
            customColor: session.customColor,
            notes: session.notes,
            isRestored: session.isRestored,
            ticketId: session.ticketId,
            ticketTitle: session.ticketTitle,
            worktreePaths: session.worktreePaths,
            launchCheckpoint: session.launchCheckpoint,
            changeSummary: session.changeSummary,
            parentSessionId: session.parentSessionId,
            spawnRequest: session.spawnRequest,
          });

          restoredNodes.push({
            id: session.nodeId,
            type: "agent",
            position,
            data: {
              label: session.customName || session.agentName,
              agentId: session.agentId,
              color: getAgentAccentColor(session.agentId, session.customColor || agent?.color),
              icon: agent?.icon || "cpu",
              sessionId: session.sessionId,
            },
          });
        });

        hasRestoredRef.current = true;
        setNodes(restoredNodes);
        storeSetNodes(restoredNodes);
      })
      .catch(console.error);
  }, [agents]); // eslint-disable-line react-hooks/exhaustive-deps — store functions are stable via getState

  // Helper to save all positions - accepts nodes directly to avoid sync issues
  const saveAllPositions = useCallback((nodesToSave?: typeof nodes) => {
    const currentNodes = nodesToSave || useStore.getState().nodes;
    saveMultiplayerLayout(currentNodes);
    if (currentNodes.length === 0) return;

    const positions: Record<string, { x: number; y: number }> = {};
    const GRID_SIZE = 24;
    currentNodes.forEach((node) => {
      // Only save agent positions to state/positions
      if (node.type === "agent") {
        positions[node.id] = {
          x: Math.round(node.position.x / GRID_SIZE) * GRID_SIZE,
          y: Math.round(node.position.y / GRID_SIZE) * GRID_SIZE,
        };
      }
      // Save category positions/sizes separately
      if (node.type === "category") {
        // Get dimensions - could be in style, measured, or width/height
        const width = node.measured?.width || node.width || (typeof node.style?.width === 'number' ? node.style.width : parseInt(node.style?.width as string) || 250);
        const height = node.measured?.height || node.height || (typeof node.style?.height === 'number' ? node.style.height : parseInt(node.style?.height as string) || 200);

        fetch(`/api/categories/${node.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            position: {
              x: Math.round(node.position.x / GRID_SIZE) * GRID_SIZE,
              y: Math.round(node.position.y / GRID_SIZE) * GRID_SIZE,
            },
            width,
            height,
          }),
        }).catch(console.error);
      }
    });
    if (Object.keys(positions).length > 0) {
      fetch("/api/state/positions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positions }),
      }).catch(console.error);
    }
  }, [nodes]);

  // Save positions on window close/refresh
  useEffect(() => {
    const handleBeforeUnload = () => {
      saveAllPositions();
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [saveAllPositions]);

  // Save positions when nodes are moved or resized
  const handleNodesChange = useCallback((changes: NodeChange[]) => {
    // Intercept keyboard delete — confirm before removing, then do proper server cleanup
    const removeChanges = changes.filter((c) => c.type === "remove");
    if (removeChanges.length > 0) {
      const state = useStore.getState();
      const sessionIds = removeChanges.flatMap((change) => "id" in change && state.sessions.has(change.id) ? [change.id] : []);
      if (sessionIds.length) state.requestDeleteSessions(sessionIds);
      const otherRemoves = removeChanges.filter((change) => "id" in change && !state.sessions.has(change.id));
      const approvedOther = otherRemoves.length && window.confirm(`Delete ${otherRemoves.length} selected canvas item${otherRemoves.length === 1 ? "" : "s"}?`) ? otherRemoves : [];
      changes = [...changes.filter((change) => change.type !== "remove"), ...approvedOther];
    }

    onNodesChange(changes);

    const positionChanges = changes.filter(
      (c) => c.type === "position" && "dragging" in c && c.dragging === false
    );
    // Check for dimension changes - resizing property might be true, false, or undefined
    const dimensionChanges = changes.filter(
      (c) => c.type === "dimensions" && (!("resizing" in c) || c.resizing === false)
    );

    if (positionChanges.length > 0 || dimensionChanges.length > 0) {
      if (positionUpdateTimeout.current) {
        clearTimeout(positionUpdateTimeout.current);
      }
      // Compute updated nodes immediately to avoid sync delay issues
      const updatedNodes = applyNodeChanges(changes, nodes);
      positionUpdateTimeout.current = setTimeout(() => {
        saveAllPositions(updatedNodes);
      }, 300);
    }
  }, [onNodesChange, saveAllPositions, nodes]);

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: any) => {
      // The canvas is a map beside the workspace: picking a card opens that
      // chat as a pane and leaves the map where it is.
      if (node.type === "agent") useStore.getState().openSessionInFocus(node.id);
    },
    []
  );

  // Clicking the canvas background must not deselect the chat being read.
  const onPaneClick = useCallback(() => {}, []);

  const isEmpty = !showSharedCanvas && !canvasNodes.some(node => !node.hidden);

  return (
    <div
      data-view={viewMode}
      className={`workspace-shell relative flex h-screen w-screen flex-col overflow-hidden ${
        isFullscreen ? "workspace-shell-fullscreen" : ""
      }`}
      style={{
        background: "var(--app-chrome)",
        "--workspace-bg": workspace.canvas,
        "--workspace-bg-dark": workspace.canvasDark,
        "--workspace-atmosphere": canvasAtmosphere,
        "--workspace-dots": workspace.dots,
        "--workspace-controls": workspace.controls,
        "--workspace-border": workspace.border,
      } as CSSProperties}
    >
      {viewMode !== "focus" && <Header isFullscreen={isFullscreen} />}

      <div className="flex-1 relative min-h-0">
        <div
          className="absolute inset-y-0 left-0 min-w-0 transition-[right] duration-300"
          style={{ right: browserDockOpen ? browserPanelWidth : 0 }}
        >
          {/* Session List Panel (left sidebar) */}
          <SessionListPanel />

          {/* The workspace (split panes) is the base layer. */}
          <FocusMode />

          {/* Canvas and the recorded timeline live in one side panel that
              floats over the workspace instead of replacing it. */}
          <SidePanel>
            {canvasPanelOpen && sidePanelTab === "canvas" && <>
              <ReactFlow
                nodes={canvasNodes}
                edges={[]}
                onNodesChange={handleNodesChange}
                onNodeClick={onNodeClick}
                onPaneClick={onPaneClick}
                nodeTypes={nodeTypes}
                fitView
                fitViewOptions={{ maxZoom: 1, minZoom: 0.5, padding: 0.2 }}
                proOptions={{ hideAttribution: true }}
                minZoom={0.3}
                maxZoom={1.5}
                nodesDraggable
                nodesConnectable={false}
                snapToGrid
                snapGrid={[24, 24]}
                style={{ background: "transparent" }}
              >
                <MultiplayerCanvasNavigation />
              </ReactFlow>
              {isEmpty && (
                <div className="side-panel-empty">
                  <strong>No chats on the canvas yet</strong>
                  <span>Start an agent and it appears here as a card you can arrange.</span>
                  <button type="button" onClick={openNewAgentDialog}>New chat <kbd>{newAgentShortcutLabel()}</kbd></button>
                </div>
              )}
            </>}
          </SidePanel>

          {/* Markdown viewer overlay */}
          <MarkdownView />

          {/* Diff viewer overlay */}
          <DiffView />

          {/* Native Probe Research workspace. The regular browser remains a
              separate dock and can sit beside this view. */}
          <ResearchView />

          <Sidebar />
          <PRBEPanel />
        </div>

        {/* Regular web browser dock. */}
        <BrowserView />
        <CodeEditorPanel />
      </div>

      <NewSessionModal
        open={addAgentModalOpen || newSessionModalOpen}
        onClose={() => {
          setAddAgentModalOpen(false);
          setNewSessionModalOpen(false);
          setNewSessionForNodeId(null);
        }}
        existingSession={newSessionForNodeId ? sessions.get(newSessionForNodeId) : undefined}
        existingNodeId={newSessionForNodeId || undefined}
      />

      <DeleteSessionsDialog />
      <AgentLaunchStatus />
      <UndoDeleteToast />
      <AgentActivityCenter />
      <CommandPalette />
      <FocusPicker />
      <PRBEInteractionDialog />
      <NativeMultiplayer />
      <NativeSyncNotice />
    </div>
  );
}

function App() {
  useApplyColorScheme();
  return (
    <ReactFlowProvider>
      <AppContent />
    </ReactFlowProvider>
  );
}

export default App;
