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
    setViewMode,
    focusedSessionIds,
    focusLayout,
    setFocusLayout,
    workspaceViews,
    setWorkspaceView: saveWorkspaceView,
    setSelectedNodeId,
    removeFocusedSession,
    selectedNodeId,
    sessions,
    nodes,
    setNewSessionModalOpen,
    setNewSessionForNodeId,
    browserPanelOpen,
    setBrowserPanelOpen,
  } = useStore();

  const [activePane, setActivePane] = useState<string | null>(null);
  const workspaceView = workspaceViews[activePane || focusedSessionIds[0]] || "chat";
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
        .filter((entry) => entry.session != null),
    [focusedSessionIds, nodes, sessions],
  );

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
    // Session data restores after the UI preference. Only leave focus when
    // there are truly no pinned ids; an unresolved id may appear a moment
    // before its live session during startup.
    if (viewMode === "focus" && focusedSessionIds.length === 0) {
      setViewMode("canvas");
    }
  }, [focusedSessionIds.length, setViewMode, viewMode]);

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
      if (focusedSessionIds.length <= 1) setViewMode("canvas");
    },
    [activePane, focusedSessionIds.length, removeFocusedSession, setViewMode],
  );

  if (viewMode !== "focus" || focusedSessions.length === 0) return null;

  const renderSessionWorkspace = (
    entry: (typeof focusedSessions)[number],
    showPaneHeader: boolean,
  ) => {
    const info = entry.session!;
    const cwd = info.cwd || info.originalCwd || "~";
    const status = statusConfig[info.status] || statusConfig.idle;
    const color = getAgentAccentColor(info.agentId, info.customColor || info.color);
    const title = info.customName || info.agentName;
    const paneView = workspaceViews[entry.nodeId] || "chat";
    if (paneView !== "chat") terminalVisited.current.add(entry.nodeId);

    const terminal = (
      <div className="relative h-full min-h-0 overflow-hidden bg-[var(--focus-charcoal)]">
        <Terminal
          key={`focus-${info.sessionId}`}
          sessionId={info.sessionId}
          color={color}
          nodeId={entry.nodeId}
          cwd={info.cwd}
          glass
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
        className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--focus-charcoal)]"
        aria-label={`${title} focus pane`}
      >
        {showPaneHeader && <header className="flex h-10 flex-shrink-0 items-center gap-2 border-b border-white/[0.055] px-3">
          <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-[6px] bg-white/[0.035]">
            <AgentIcon
              agentId={info.agentId}
              iconId={(entry.node?.data?.icon as string) || info.agentId}
              className="h-3 w-3"
              style={{ color }}
            />
          </span>
          <strong className="pane-heading min-w-0 flex-1 truncate text-[11px] text-zinc-300">{title}</strong>
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: status.color }} />
          <span className="text-[9px]" style={{ color: status.color }}>{status.label}</span>
          <details className="pane-workspace-menu" onKeyDown={event => { if (event.key === "Escape") { event.currentTarget.open = false; event.stopPropagation(); } }}>
            <summary aria-label={`${title}: View options`}><Codicon name="ellipsis" size={16} /></summary>
            <div className="pane-workspace-options" onClick={event => { const details = event.currentTarget.closest("details"); if (details) details.open = false; }}>
              {(["chat", "terminal", "split"] as const).map(view => <button key={view} type="button" aria-pressed={paneView === view} aria-label={`${title}: ${view === "split" ? "Chat and terminal" : view === "chat" ? "Chat" : "Terminal"}`} onClick={() => { activatePane(entry.nodeId); saveWorkspaceView(entry.nodeId, view); }}><Codicon name={view === "chat" ? "comment-discussion" : view === "terminal" ? "terminal" : "layout-sidebar-right"} size={14} />{view === "chat" ? "Chat" : view === "terminal" ? "Console" : "Chat and console"}</button>)}
            </div>
          </details>
          <WorkspaceIconButton
            icon="close"
            label={`Close ${title}`}
            onClick={() => handleRemoveFocusedSession(entry.nodeId)}
            className="h-6 w-6"
            iconSize={11}
          />
        </header>}
        <div className="min-h-0 flex-1">{content}</div>
      </section>
    );
  };

  const sessionBody = <div className={`focus-session-layout focus-layout-${focusLayout}`} aria-label="Open chats">
    {focusedSessions.map((entry) => renderSessionWorkspace(entry, focusedSessions.length > 1))}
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
      style={{ background: "var(--focus-charcoal)" }}
    >
      <header className="focus-toolbar titlebar-drag">
        <div className="pane-chat-identity">
          <strong>{focusedSessions.length > 1 ? `${focusedSessions.length} chats` : (focusedSessions[0].session!.customName || focusedSessions[0].session!.agentName)}</strong>
          <span>{(focusedSessions.find(entry => entry.nodeId === activePane) || focusedSessions[0]).session!.cwd?.split(/[\\/]/).filter(Boolean).pop()}</span>
        </div>
        <nav className="focus-toolbar-tools titlebar-no-drag" aria-label="Focus tools">
          <button type="button" className="pane-return-canvas" onClick={() => setViewMode("canvas")}><Codicon name="layout" size={15} /><span>Canvas</span></button>
          {focusedSessions.length === 1 && workspaceView !== "chat" && <WorkspaceIconButton icon="comment-discussion" label="Back to chat" onClick={() => setWorkspaceView("chat")} iconSize={16} />}
          {focusedSessions.length > 1 && <select aria-label="Chat layout" value={focusLayout} onChange={event => setFocusLayout(event.target.value as "columns" | "grid")} className="mx-1 rounded bg-surface px-2 py-1 text-[11px] text-zinc-300"><option value="columns">Side by side</option><option value="grid">Grid</option></select>}
          <details className="pane-workspace-menu" onKeyDown={event => { if (event.key === "Escape") { event.currentTarget.open = false; event.stopPropagation(); } }}>
            <summary aria-label="More workspace tools"><Codicon name="ellipsis" size={18} /></summary>
            <div className="pane-workspace-options" onClick={event => { const details = event.currentTarget.closest("details"); if (details) details.open = false; }}>
              <button type="button" onClick={() => setWorkspaceView("chat")}><Codicon name="comment-discussion" size={15} />Chat</button>
              <button type="button" aria-label="Terminal" onClick={() => setWorkspaceView("terminal")}><Codicon name="terminal" size={15} />Console</button>
              <button type="button" onClick={() => setWorkspaceView("split")}><Codicon name="layout-sidebar-right" size={15} />Chat and console</button>
              <button type="button" onClick={() => setViewMode("canvas")}><Codicon name="layout" size={15} />Canvas</button>
              <button type="button" onClick={() => useStore.getState().setActivityCenterOpen(!useStore.getState().activityCenterOpen)}><Codicon name="bell" size={15} />Notifications</button>
              <button type="button" onClick={() => { if (researchPanelOpen) closeResearchPanel(); else { researchPanelDismissedRef.current = false; setResearchPanelOpen(true); } }}><Codicon name="graph-line" size={15} />Model training</button>
              <button type="button" onClick={() => setBrowserPanelOpen(!browserPanelOpen)}><Codicon name="globe" size={15} />Browser</button>
            </div>
          </details>
          <button type="button" className="pane-new-chat" aria-label="New session" onClick={() => { setNewSessionForNodeId(null); setNewSessionModalOpen(true); }}><Codicon name="add" size={16} /><span>New chat</span></button>
        </nav>
      </header>

      <main className="min-h-0 min-w-0 flex-1 overflow-hidden">{body}</main>
    </motion.div>
  );
}
