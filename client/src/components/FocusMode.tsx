import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useStore, type AgentStatus } from "../stores/useStore";
import { AgentIcon, getAgentAccentColor } from "./AgentIcon";
import { Codicon } from "./Codicon";
import { InPaneMarkdown } from "./InPaneMarkdown";
import { ResearchView } from "./ResearchView";
import { ResizableSplit } from "./ResizableSplit";
import { SessionChat } from "./SessionChat";
import { Terminal } from "./Terminal";
import { WorkspaceIconButton } from "./WorkspaceChrome";
import { focusGrid } from "../utils/focusLayout";
import { HomeComposer } from "./HomeComposer";
import { StartChatsRequest } from "./StartChatsRequest";

// Only Claude and Codex have a chat view. Every other agent opens in its console.
const hasChat = (agentId: string | undefined) => /claude|codex/i.test(agentId || "");

const statusConfig: Record<AgentStatus, { label: string; color: string }> = {
  creating: { label: "Creating…", color: "#818CF8" },
  running: { label: "Working", color: "#22C55E" },
  tool_calling: { label: "Working", color: "#22C55E" },
  waiting_input: { label: "Needs input", color: "#D97652" },
  idle: { label: "Ready", color: "var(--status-ready)" },
  disconnected: { label: "Offline", color: "#6B7280" },
  error: { label: "Error", color: "#EF4444" },
};

type WorkspaceView = "chat" | "terminal" | "split";

export function FocusMode() {
  const {
    viewMode,
    focusedSessionIds,
    focusLayout,
    pinnedSessionIds,
    togglePinnedSession,
    workspaceViews,
    setWorkspaceView: saveWorkspaceView,
    setSelectedNodeId,
    removeFocusedSession,
    selectedNodeId,
    sessions,
    nodes,
    hideStartedChats,
    setHideStartedChats,
  } = useStore();

  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(1024);
  const [activePane, setActivePane] = useState<string | null>(null);
  const activeId = activePane || focusedSessionIds[0];
  const workspaceView = hasChat(sessions.get(activeId)?.agentId) ? workspaceViews[activeId] || "chat" : "terminal";
  const setWorkspaceView = useCallback((view: WorkspaceView) => {
    const id = activePane || focusedSessionIds[0];
    if (id) saveWorkspaceView(id, view);
  }, [activePane, focusedSessionIds, saveWorkspaceView]);
  const terminalVisited = useRef(new Set<string>());
  const paneRefs = useRef(new Map<string, HTMLElement>());
  const activatePane = useCallback((id: string) => { setActivePane(id); setSelectedNodeId(id); }, [setSelectedNodeId]);
  useEffect(() => { if (activePane) paneRefs.current.get(activePane)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [activePane]);
  const [openedFiles, setOpenedFiles] = useState<Record<string, string | null>>({});
  const [researchPanelOpen, setResearchPanelOpen] = useState(false);
  const [researchTarget, setResearchTarget] = useState<{ run?: string; metric?: string }>({});
  // Closing the research panel is a user decision; agent tool activity must
  // not be able to undo it. Only a manual reopen clears the dismissal.
  const researchPanelDismissedRef = useRef(false);
  const closeResearchPanel = useCallback(() => {
    researchPanelDismissedRef.current = true;
    setResearchPanelOpen(false);
  }, []);
  const focusedSessions = useMemo(
    () =>
      focusedSessionIds
        .map((nodeId) => ({
          nodeId,
          session: sessions.get(nodeId),
          node: nodes.find((node) => node.id === nodeId),
        }))
        .filter((entry) => entry.session != null)
        // Chats that agents started stay out of the way when asked to.
        .filter((entry) => !(hideStartedChats && entry.session!.parentSessionId)),
    [focusedSessionIds, nodes, sessions, hideStartedChats],
  );

  useEffect(() => {
    const element = layoutRef.current;
    if (!element) return;
    const measure = () => { if (element.clientWidth > 0) setLayoutWidth(element.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewMode, researchPanelOpen, focusedSessions.length > 0]);
  const grid = focusGrid(focusedSessions.length, layoutWidth);

  useEffect(() => {
    if (selectedNodeId && focusedSessions.some((entry) => entry.nodeId === selectedNodeId)) {
      setActivePane(selectedNodeId);
      return;
    }
    if (!activePane || !focusedSessions.some((entry) => entry.nodeId === activePane)) {
      setActivePane(focusedSessions[0]?.nodeId ?? null);
    }
  }, [activePane, focusedSessions, selectedNodeId]);

  useEffect(() => {
    const openWorkspaceView = (event: Event) => {
      const nextView = (event as CustomEvent<WorkspaceView>).detail;
      if (nextView === "chat" || nextView === "terminal" || nextView === "split") {
        setWorkspaceView(nextView);
      }
    };
    window.addEventListener("openui:workspace-view", openWorkspaceView);
    return () => window.removeEventListener("openui:workspace-view", openWorkspaceView);
  }, [setWorkspaceView]);

  useEffect(() => {
    const toggleTerminal = (event: KeyboardEvent) => {
      if (viewMode !== "focus" || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "j" || event.altKey || event.isComposing) return;
      event.preventDefault();
      setWorkspaceView(workspaceView === "terminal" ? "chat" : "terminal");
    };
    window.addEventListener("keydown", toggleTerminal);
    return () => window.removeEventListener("keydown", toggleTerminal);
  }, [viewMode, workspaceView, setWorkspaceView]);

  useEffect(() => {
    const openResearchPanel = (event: Event) => {
      const detail = (event as CustomEvent<{ run?: string; metric?: string }>).detail || {};
      setResearchTarget(detail);
      if (researchPanelDismissedRef.current) return;
      setResearchPanelOpen(true);
    };
    window.addEventListener("openui:probe-research", openResearchPanel);
    return () => window.removeEventListener("openui:probe-research", openResearchPanel);
  }, []);

  const handleRemoveFocusedSession = useCallback(
    (nodeId: string) => {
      removeFocusedSession(nodeId);
      if (activePane === nodeId) setActivePane(null);
    },
    [activePane, removeFocusedSession],
  );

  if (viewMode !== "focus") return null;

  // Home with nothing open: a chat box to start from, and the window stays draggable.
  if (focusedSessions.length === 0) {
    return <div className="focus-glass-stage workspace-empty absolute inset-0 z-30 flex flex-col overflow-hidden">
      <div className="workspace-empty-drag titlebar-drag" aria-hidden="true" />
      <main className="workspace-empty-main">
        <HomeComposer />
      </main>
    </div>;
  }

  const renderSessionWorkspace = (
    entry: (typeof focusedSessions)[number],
    index: number,
  ) => {
    const info = entry.session!;
    const cwd = info.cwd || info.originalCwd || "~";
    const status = statusConfig[info.status] || statusConfig.idle;
    const color = getAgentAccentColor(info.agentId, info.customColor || info.color);
    const title = info.customName || info.agentName;
    const startedCount = [...sessions.values()].filter(session => session.parentSessionId === info.sessionId).length;
    const paneView = hasChat(info.agentId) ? workspaceViews[entry.nodeId] || "chat" : "terminal";
    if (paneView !== "chat") terminalVisited.current.add(entry.nodeId);
    // In words, not only a dot: what this agent is doing right now.
    const paneState = info.status === "waiting_input" ? "Waiting for you" : info.status === "error" ? "Error" : info.status === "disconnected" ? "Offline"
      : info.status === "creating" ? "Starting" : info.status === "running" || info.status === "tool_calling" ? (info.currentTool ? `Using ${info.currentTool}` : "Working") : "";

    const terminal = (
      <div className="relative h-full min-h-0 overflow-hidden bg-[var(--focus-charcoal)]">
        <Terminal
          key={`focus-${info.sessionId}`}
          sessionId={info.sessionId}
          color={color}
          nodeId={entry.nodeId}
          cwd={info.cwd}
          glass
          offlineCard={paneView === "terminal"}
          onOpenFile={(path) =>
            setOpenedFiles((current) => ({ ...current, [entry.nodeId]: path }))
          }
        />
        <AnimatePresence>
          {openedFiles[entry.nodeId] && (
            <InPaneMarkdown
              key={openedFiles[entry.nodeId]!}
              path={openedFiles[entry.nodeId]!}
              onClose={() =>
                setOpenedFiles((current) => ({ ...current, [entry.nodeId]: null }))
              }
            />
          )}
        </AnimatePresence>
      </div>
    );

    const chat = (
      <SessionChat
        key={`chat-${info.sessionId}`}
        sessionId={info.sessionId}
        directory={cwd}
        statusLabel={status.label}
        statusColor={status.color}
        agentId={info.agentId}
        agentName={info.agentName}
        agentColor={color}
        showHeader={false}
        autoFocus={activePane === entry.nodeId && paneView !== "terminal"}
      />
    );

    // Keep each chat mounted while switching views: draft, scroll and open
    // tool cards survive. Terminals mount on first use and stay connected.
    const content = <div className={`focus-pane-content focus-pane-${paneView}`}>
      <div className="focus-pane-chat" hidden={paneView === "terminal"}>{chat}</div>
      {terminalVisited.current.has(entry.nodeId) && <div className="focus-pane-terminal" hidden={paneView === "chat"}>{terminal}</div>}
    </div>;

    return (
      <section
        key={entry.nodeId}
        ref={(element) => { if (element) paneRefs.current.set(entry.nodeId, element); else paneRefs.current.delete(entry.nodeId); }}
        onPointerDown={() => activatePane(entry.nodeId)}
        onFocusCapture={() => activatePane(entry.nodeId)}
        className="focus-session-pane flex h-full min-h-0 min-w-0 flex-col bg-[var(--focus-charcoal)]"
        style={focusLayout === "grid" ? { gridColumn: `span ${grid.spans[index]}` } : undefined}
        data-active={activePane === entry.nodeId}
        data-agent={/claude/i.test(info.agentId) ? "claude" : /codex/i.test(info.agentId) ? "codex" : "other"}
        data-attention={info.status === "waiting_input" || info.status === "error" ? info.status : undefined}
        data-busy={info.status === "running" || info.status === "tool_calling" || info.status === "creating" ? "true" : undefined}
        aria-label={`${title} focus pane`}
      >
        <header className="focus-pane-header titlebar-drag">
          <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-[6px] bg-white/[0.035]">
            <AgentIcon
              agentId={info.agentId}
              iconId={(entry.node?.data?.icon as string) || info.agentId}
              className="h-3 w-3"
              style={{ color }}
            />
          </span>
          <strong title={title} className="pane-heading min-w-0 flex-1 truncate text-[11px] text-zinc-300">{title}</strong>
          {startedCount > 0 && <button type="button" className="focus-pane-started titlebar-no-drag" aria-pressed={hideStartedChats} aria-label={`${startedCount} ${startedCount === 1 ? "chat" : "chats"} started by ${title}. ${hideStartedChats ? "Show" : "Hide"} started chats`} title={hideStartedChats ? "Show the chats this agent started" : "Hide the chats this agent started"} onClick={() => setHideStartedChats(!hideStartedChats)}><Codicon name={hideStartedChats ? "eye-closed" : "type-hierarchy-sub"} size={12} />{startedCount}</button>}
          {paneState && <span className="focus-pane-state" aria-hidden="true" data-tone={info.status === "waiting_input" ? "attention" : info.status === "error" ? "error" : info.status === "disconnected" ? "off" : "busy"}>{paneState}</span>}
          <span className="focus-pane-status" role="status" aria-label={status.label} title={status.label} style={{ backgroundColor: status.color }} />
          <button type="button" className="focus-pane-pin titlebar-no-drag" aria-label={`${pinnedSessionIds.includes(entry.nodeId) ? "Unpin" : "Pin"} ${title}`} aria-pressed={pinnedSessionIds.includes(entry.nodeId)} title={pinnedSessionIds.includes(entry.nodeId) ? "Unpin chat" : "Pin chat in Focus"} onClick={() => togglePinnedSession(entry.nodeId)}><Codicon name="pin" size={12} /></button>
          <details className="pane-workspace-menu titlebar-no-drag" onKeyDown={event => { if (event.key === "Escape") { event.currentTarget.open = false; event.stopPropagation(); } }}>
            <summary aria-label={`${title}: View options`}><Codicon name="ellipsis" size={16} /></summary>
            <div className="pane-workspace-options" onClick={event => { const details = event.currentTarget.closest("details"); if (details) details.open = false; }}>
              {hasChat(info.agentId) && (["chat", "terminal", "split"] as const).map(view => <button key={view} type="button" aria-pressed={paneView === view} aria-label={`${title}: ${view === "split" ? "Chat and terminal" : view === "chat" ? "Chat" : "Terminal"}`} onClick={() => { activatePane(entry.nodeId); saveWorkspaceView(entry.nodeId, view); }}><Codicon name={view === "chat" ? "comment-discussion" : view === "terminal" ? "terminal" : "layout-sidebar-right"} size={14} />{view === "chat" ? "Chat" : view === "terminal" ? "Console" : "Chat and console"}</button>)}
              <button type="button" onClick={() => { if (researchPanelOpen) closeResearchPanel(); else { researchPanelDismissedRef.current = false; setResearchPanelOpen(true); } }}><Codicon name="graph-line" size={14} />Model training beside chat</button>
              <button type="button" onClick={() => handleRemoveFocusedSession(entry.nodeId)}><Codicon name="close" size={14} />Close pane<kbd>⌘W</kbd></button>
              <button type="button" className="pane-workspace-danger" onClick={() => useStore.getState().requestDeleteSessions([entry.nodeId])}><Codicon name="trash" size={14} />Delete chat…<kbd>⇧⌘⌫</kbd></button>
            </div>
          </details>
          <WorkspaceIconButton
            icon="close"
            label={`Close ${title}`}
            onClick={() => handleRemoveFocusedSession(entry.nodeId)}
            className="h-6 w-6 titlebar-no-drag"
            iconSize={11}
          />
        </header>
        {info.spawnRequest && <StartChatsRequest key={info.spawnRequest.id} request={info.spawnRequest} agentName={info.agentName} />}
        <div className="min-h-0 flex-1">{content}</div>
      </section>
    );
  };

  const sessionBody = <div ref={layoutRef} className={`focus-session-layout focus-layout-${focusLayout}`} aria-label="Open chats" style={focusLayout === "grid" ? { gridTemplateRows: `repeat(${grid.rows}, minmax(min(320px, 100%), 1fr))` } : undefined}>
    {focusedSessions.map((entry, index) => renderSessionWorkspace(entry, index))}
  </div>;

  const body = researchPanelOpen ? (
    <ResizableSplit direction="row" storageKey="focus-probe-research" minPaneSize={360}>
      {sessionBody}
      <ResearchView
        embedded
        requestedRun={researchTarget.run}
        requestedMetric={researchTarget.metric}
        onClose={closeResearchPanel}
      />
    </ResizableSplit>
  ) : sessionBody;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
      className="focus-glass-stage absolute inset-0 z-30 flex flex-col overflow-hidden"
    >
      <main className="min-h-0 min-w-0 flex-1 overflow-hidden">{body}</main>
    </motion.div>
  );
}
