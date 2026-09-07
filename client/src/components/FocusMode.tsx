import { useColorScheme, type AppearanceMode } from "../theme/useColorScheme";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useStore, type AgentStatus } from "../stores/useStore";
import {
  FOCUS_BACKDROPS,
  TERMINAL_THEMES,
  getFocusBackdrop,
} from "../theme/appearance";
import { AgentIcon, getAgentAccentColor } from "./AgentIcon";
import { Codicon } from "./Codicon";
import { InPaneMarkdown } from "./InPaneMarkdown";
import { ResearchView } from "./ResearchView";
import { ResizableSplit } from "./ResizableSplit";
import { SessionChat } from "./SessionChat";
import { Terminal } from "./Terminal";
import { WorkspaceIconButton } from "./WorkspaceChrome";
import { ExpandRing } from "./micro";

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
  const colorScheme = useColorScheme();
  const appearanceMode = useStore((state) => state.appearanceMode);
  const setAppearanceMode = useStore((state) => state.setAppearanceMode);
  const {
    viewMode,
    setViewMode,
    focusedSessionIds,
    focusLayout,
    setFocusLayout,
    workspaceViews,
    setWorkspaceView: saveWorkspaceView,
    openSessionsInFocus,
    setSelectedNodeId,
    addFocusedSession,
    removeFocusedSession,
    selectedNodeId,
    sessions,
    nodes,
    setNewSessionModalOpen,
    setNewSessionForNodeId,
    terminalTheme,
    setTerminalTheme,
    focusBackdrop,
    setFocusBackdrop,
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
  const [sessionPickerOpen, setSessionPickerOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [researchPanelOpen, setResearchPanelOpen] = useState(false);
  const [researchTarget, setResearchTarget] = useState<{ run?: string; metric?: string }>({});
  // Closing the research panel is a user decision; agent tool activity must
  // not be able to undo it. Only a manual reopen clears the dismissal.
  const researchPanelDismissedRef = useRef(false);
  const closeResearchPanel = useCallback(() => {
    researchPanelDismissedRef.current = true;
    setResearchPanelOpen(false);
  }, []);
  const backdrop = getFocusBackdrop(focusBackdrop);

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

  const availableSessions = useMemo(
    () =>
      Array.from(sessions.entries())
        .filter(([nodeId]) => !focusedSessionIds.includes(nodeId))
        .map(([nodeId, session]) => ({ nodeId, session })),
    [focusedSessionIds, sessions],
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
      setAppearanceOpen(false);
      setSessionPickerOpen(false);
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

  const handleAddFocusedSession = useCallback(
    (nodeId: string) => {
      addFocusedSession(nodeId);
      activatePane(nodeId);
      setSessionPickerOpen(false);
    },
    [addFocusedSession, activatePane],
  );

  if (viewMode !== "focus" || focusedSessions.length === 0) return null;

  const activeEntry =
    focusedSessions.find((entry) => entry.nodeId === activePane) ?? focusedSessions[0];
  const activeInfo = activeEntry.session!;
  const focusTitle = activeInfo.customName || activeInfo.agentName;
  const focusCwd = activeInfo.cwd || activeInfo.originalCwd || "~";
  const focusDirectory = focusCwd.split("/").filter(Boolean).pop() || "~";
  const focusStatus = statusConfig[activeInfo.status] || statusConfig.idle;
  const displayColor = getAgentAccentColor(
    activeInfo.agentId,
    activeInfo.customColor || activeInfo.color,
  );

  const renderSessionWorkspace = (
    entry: (typeof focusedSessions)[number],
    _showPaneHeader: boolean,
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
        className={`flex h-full min-h-0 flex-col bg-[var(--focus-charcoal)] ${activeEntry.nodeId === entry.nodeId ? "ring-1 ring-inset ring-white/[0.08]" : ""}`}
        aria-label={`${title} focus pane`}
      >
        <header className="flex h-9 flex-shrink-0 items-center gap-2 border-b border-white/[0.055] px-2.5">
          <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-[6px] bg-white/[0.035]">
            <AgentIcon
              agentId={info.agentId}
              iconId={(entry.node?.data?.icon as string) || info.agentId}
              className="h-3 w-3"
              style={{ color }}
            />
          </span>
          <strong className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-zinc-400">{title}</strong>
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: status.color }} />
          <span className="text-[9px]" style={{ color: status.color }}>{status.label}</span>
          <div className="focus-pane-tabs" aria-label={`${title} view`}>
            {(["chat", "terminal", "split"] as const).map((view) => <button key={view} type="button" aria-pressed={paneView === view} title={view === "split" ? "Chat and terminal" : view === "chat" ? "Chat" : "Terminal"} aria-label={`${title}: ${view === "split" ? "Chat and terminal" : view === "chat" ? "Chat" : "Terminal"}`} onClick={() => { activatePane(entry.nodeId); saveWorkspaceView(entry.nodeId, view); }}><Codicon name={view === "chat" ? "comment-discussion" : view === "terminal" ? "terminal" : "split-horizontal"} size={12} /></button>)}
          </div>
          <WorkspaceIconButton
            icon="close"
            label={`Close ${title}`}
            onClick={() => handleRemoveFocusedSession(entry.nodeId)}
            className="h-6 w-6"
            iconSize={11}
          />
        </header>
        <div className="min-h-0 flex-1">{content}</div>
      </section>
    );
  };

  const sessionBody = <div className={`focus-session-layout focus-layout-${focusLayout}`} aria-label="Open chats">
    {focusedSessions.map((entry) => renderSessionWorkspace(entry, true))}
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
      style={{ background: colorScheme === "light" ? "var(--focus-charcoal)" : backdrop.background }}
    >
      <div className="focus-charcoal-header absolute inset-x-0 top-0 z-[70] h-12" aria-hidden="true" />
      <div className="titlebar-drag pointer-events-none absolute inset-x-0 top-0 z-[75] flex h-12 items-center px-3">
        <div className="focus-charcoal-control titlebar-no-drag pointer-events-auto relative ml-[92px] min-w-0 rounded-[11px] p-0.5">
          <button
            type="button"
            onClick={() => {
              setAppearanceOpen(false);
              setSessionPickerOpen((open) => !open);
            }}
            className="flex h-9 min-w-[210px] max-w-[430px] items-center gap-2.5 rounded-[9px] px-2.5 text-left transition-colors hover:bg-white/[0.055] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            aria-expanded={sessionPickerOpen}
          >
            <span
              className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-[7px] border border-white/[0.06] bg-white/[0.035]"
            >
              <AgentIcon
                agentId={activeInfo.agentId}
                iconId={(activeEntry.node?.data?.icon as string) || activeInfo.agentId}
                className="h-3.5 w-3.5"
                style={{ color: displayColor }}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-semibold leading-4 text-zinc-100">
                {focusTitle}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-[9px] leading-3 text-zinc-600">
                <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full" style={{ backgroundColor: focusStatus.color }} />
                <span style={{ color: focusStatus.color }}>{focusStatus.label}</span>
                <span aria-hidden="true">·</span>
                <span className="truncate" title={focusCwd}>{focusDirectory}</span>
              </span>
            </span>
            <Codicon name="chevron-down" size={11} className="flex-shrink-0 text-zinc-600" />
          </button>

          <AnimatePresence>
            {sessionPickerOpen && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                className="workspace-glass-menu absolute left-0 top-12 z-[90] w-72 overflow-hidden rounded-[11px]"
              >
                <div className="flex items-center justify-between border-b border-white/[0.065] px-3 py-2 text-[11px] text-zinc-400">
                  <span>Chats · {focusedSessions.length} open</span>
                  <button type="button" className="rounded bg-surface-active px-2 py-1 text-zinc-200" onClick={() => { openSessionsInFocus([...sessions.keys()]); setSessionPickerOpen(false); }}>Open all</button>
                </div>
                <div className="max-h-72 overflow-y-auto py-1">
                  {focusedSessions.map(({ nodeId, session, node }) => {
                    if (!session) return null;
                    const color = getAgentAccentColor(
                      session.agentId,
                      session.customColor || session.color,
                    );
                    const status = statusConfig[session.status] || statusConfig.idle;
                    return (
                      <div key={nodeId} className="group flex items-center px-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            activatePane(nodeId);
                            setSessionPickerOpen(false);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[7px] px-2 py-2 text-left transition-colors hover:bg-white/[0.055]"
                        >
                          <AgentIcon
                            agentId={session.agentId}
                            iconId={(node?.data?.icon as string) || session.agentId}
                            className="h-3.5 w-3.5 flex-shrink-0"
                            style={{ color }}
                          />
                          <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-300">
                            {session.customName || session.agentName}
                          </span>
                          <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full" style={{ backgroundColor: status.color }} />
                          {nodeId === activeEntry.nodeId && <Codicon name="check" size={12} className="text-zinc-300" />}
                        </button>
                        {focusedSessions.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveFocusedSession(nodeId)}
                            className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[7px] text-zinc-700 opacity-0 transition-[opacity,color,background-color] hover:bg-white/[0.055] hover:text-zinc-300 group-hover:opacity-100"
                            aria-label="Remove from focus"
                          >
                            <Codicon name="close" size={11} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {availableSessions.length > 0 && (
                    <>
                      <div className="mx-3 my-1 h-px bg-white/[0.065]" />
                      <div className="px-3 py-1 text-[9px] uppercase tracking-[0.1em] text-zinc-700">Open session</div>
                      {availableSessions.map(({ nodeId, session }) => (
                        <button
                          key={nodeId}
                          type="button"
                          onClick={() => handleAddFocusedSession(nodeId)}
                          className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] text-zinc-500 transition-colors hover:bg-white/[0.055] hover:text-zinc-200"
                        >
                          <Codicon name="add" size={12} />
                          <span className="truncate">{session.customName || session.agentName}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="workspace-command-zone titlebar-no-drag pointer-events-auto relative ml-auto flex h-12 items-center justify-end pl-10">
        <nav className="focus-charcoal-control relative flex items-center gap-0.5 rounded-[11px] p-1" aria-label="Focus tools">
          <WorkspaceIconButton
            icon="zoom-out"
            label="Canvas"
            interaction="nudge-left"
            onClick={() => setViewMode("canvas")}
            title="Back to canvas (Escape)"
            iconSize={14}
          />
          <span className="mx-0.5 h-4 w-px bg-white/[0.075]" />
          <div className="focus-charcoal-segment flex items-center gap-0.5 rounded-[7px] p-0.5">
            <WorkspaceIconButton
              icon="comment-discussion"
              label="Chat"
              active={workspaceView === "chat"}
              onClick={() => setWorkspaceView("chat")}
              className="h-7 w-7"
              iconSize={14}
            />
            <WorkspaceIconButton
              icon="terminal"
              label="Terminal"
              title="Terminal (Cmd/Ctrl+J)"
              active={workspaceView === "terminal"}
              onClick={() => setWorkspaceView("terminal")}
              className="h-7 w-7"
              iconSize={14}
            />
            <WorkspaceIconButton
              icon="split-horizontal"
              label="Chat and terminal"
              active={workspaceView === "split"}
              onClick={() => setWorkspaceView("split")}
              className="h-7 w-7"
              iconSize={14}
            />
          </div>
          <select aria-label="Chat layout" value={focusLayout} onChange={(event) => setFocusLayout(event.target.value as "columns" | "grid")} className="mx-1 rounded bg-surface px-2 py-1 text-[11px] text-zinc-300">
            <option value="columns">Side by side</option><option value="grid">Grid</option>
          </select>
          <WorkspaceIconButton icon="add" label="Add chats" title="Choose chats or open all" onClick={() => { setSessionPickerOpen((open) => !open); setAppearanceOpen(false); }} iconSize={14} />
          <WorkspaceIconButton icon="bell" label="Notifications" title="Done-only notifications" active={useStore.getState().activityCenterOpen} onClick={() => useStore.getState().setActivityCenterOpen(!useStore.getState().activityCenterOpen)} badge={useStore.getState().agentActivityEvents.some((event) => event.createdAt > useStore.getState().activityLastSeenAt) ? <span className="absolute right-0 top-0 h-2 w-2 rounded-full bg-[#86efac]" /> : undefined} iconSize={14} />
          <WorkspaceIconButton
            icon="graph-line"
            label="Model training"
            active={researchPanelOpen}
            onClick={() => {
              setAppearanceOpen(false);
              setSessionPickerOpen(false);
              if (researchPanelOpen) {
                closeResearchPanel();
              } else {
                researchPanelDismissedRef.current = false;
                setResearchPanelOpen(true);
              }
            }}
            title="Probe model training"
            iconSize={14}
          />
          <WorkspaceIconButton
            icon="globe"
            label="Browser"
            active={browserPanelOpen}
            onClick={() => {
              setAppearanceOpen(false);
              setSessionPickerOpen(false);
              setBrowserPanelOpen(!browserPanelOpen);
            }}
            title="Browser dock (Cmd+Shift+B)"
            iconSize={14}
          />
          <WorkspaceIconButton
            icon="add"
            label="New session"
            interaction="rotate-quarter"
            onClick={() => {
              setAppearanceOpen(false);
              setSessionPickerOpen(false);
              setNewSessionForNodeId(null);
              setNewSessionModalOpen(true);
            }}
            iconSize={14}
          />
          <div className="relative">
            <WorkspaceIconButton
              icon="symbol-color"
              label="Appearance"
              active={appearanceOpen}
              onClick={() => {
                setSessionPickerOpen(false);
                setAppearanceOpen((open) => !open);
              }}
              iconSize={14}
            />
            <AnimatePresence>
              {appearanceOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                  className="workspace-glass-menu absolute right-0 top-10 z-[90] w-64 rounded-[10px] p-3"
                >
                  <label className="block text-xs text-zinc-400">Appearance
                    <select aria-label="Appearance mode" value={appearanceMode} onChange={(event) => setAppearanceMode(event.target.value as AppearanceMode)} className="my-2 w-full rounded-lg border border-border bg-surface px-2 py-2 text-zinc-100">
                      <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
                    </select>
                  </label>
                  {colorScheme === "light" ? <p className="mt-1 text-xs text-zinc-500">Chat, code, and Terminal use light colors.</p> : <>
                  <div className="text-[9px] font-medium uppercase tracking-[0.1em] text-zinc-600">Backdrop</div>
                  <div className="mt-2 flex items-center gap-2">
                    {FOCUS_BACKDROPS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => setFocusBackdrop(option.id)}
                        className={`relative h-7 w-7 rounded-full border transition-transform duration-150 hover:scale-105 ${focusBackdrop === option.id ? "border-zinc-200" : "border-white/10"}`}
                        style={{
                          background:
                            option.preview.length > 1
                              ? `linear-gradient(135deg, ${option.preview.join(", ")})`
                              : option.preview[0],
                        }}
                        title={`${option.name}: ${option.description}`}
                      >
                        <ExpandRing active={focusBackdrop === option.id} />
                      </button>
                    ))}
                  </div>
                  <div className="mt-4 text-[9px] font-medium uppercase tracking-[0.1em] text-zinc-600">Terminal</div>
                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    {TERMINAL_THEMES.map((theme) => (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => setTerminalTheme(theme.id)}
                        className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-[10px] transition-colors ${terminalTheme === theme.id ? "border-white/20 bg-white/[0.07] text-zinc-200" : "border-white/[0.06] text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-300"}`}
                      >
                        <span className="h-3 w-3 rounded-sm" style={{ backgroundColor: theme.background }} />
                        {theme.name}
                      </button>
                    ))}
                  </div>
                  </>}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </nav>
        </div>
      </div>

      <main className="min-h-0 flex-1 pt-12">{body}</main>
    </motion.div>
  );
}
