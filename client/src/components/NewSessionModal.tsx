import { agentWorkingDirectory } from "../utils/agentLauncher";
import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
  X,
  FolderOpen,
  Terminal,
  Plus,
  Minus,
  Search,
  Loader2,
  GitBranch,
  AlertCircle,
  Ticket,
  Home,
  ArrowUp,
  Github,
  RefreshCw,
} from "./icons";
import { useReactFlow } from "@xyflow/react";
import { useStore, Agent, AgentSession } from "../stores/useStore";
import { AgentIcon, getAgentAccentColor } from "./AgentIcon";
import { DEFAULT_GEMINI_MODEL, GEMINI_MODELS, geminiModelFromArgs, withGeminiModel } from "../utils/geminiModels";

const BRAND_AGENTS = ["claude", "codex", "gemini"];

// Starting arguments when an agent is picked. Gemini keeps the model of the
// chat it replaces, otherwise starts on the default model.
function defaultArgsFor(agentId: string | undefined, previousCommand = ""): string {
  if (agentId === "claude") return "--dangerously-skip-permissions";
  if (agentId === "codex") return "--yolo";
  if (agentId === "gemini") return withGeminiModel("", geminiModelFromArgs(previousCommand) || DEFAULT_GEMINI_MODEL);
  return "";
}

// Pane has no Gemini chat view yet, so Gemini opens in Terminal.
const startingViewFor = (agentId: string) => (agentId === "gemini" ? "terminal" : "chat");

interface LinearTicket {
  id: string;
  identifier: string;
  title: string;
  url: string;
  state: { name: string; color: string };
  priority: number;
  assignee?: { name: string };
  team?: { name: string; key: string };
}

interface GitHubIssue {
  id: number;
  number: number;
  title: string;
  url: string;
  state: string;
  labels: { name: string; color: string }[];
  assignee?: { login: string };
}

interface DetectedRepo {
  name: string;
  path: string;
  branch: string;
  dirty: boolean;
  defaultBranch: string;
}

interface NewSessionModalProps {
  open: boolean;
  onClose: () => void;
  // If provided, we're replacing an existing session on this node
  existingSession?: AgentSession;
  existingNodeId?: string;
}

type TabType = "blank" | "linear" | "github";

// Node dimensions for collision detection
const NODE_WIDTH = 200;
const NODE_HEIGHT = 120;
const SPACING = 24; // Grid snap size
const MAX_RECENT_DIRECTORIES = 5;

function getDirectoryName(path: string): string {
  const normalizedPath = path.replace(/\/+$/, "");
  return normalizedPath.split("/").pop() || path;
}

// Find a free position near the target that doesn't overlap existing nodes
function findFreePosition(
  targetX: number,
  targetY: number,
  existingNodes: { position?: { x: number; y: number } }[],
  count: number = 1
): { x: number; y: number }[] {
  const positions: { x: number; y: number }[] = [];
  const GRID = SPACING;

  // Snap target to grid
  const startX = Math.round(targetX / GRID) * GRID;
  const startY = Math.round(targetY / GRID) * GRID;

  // Filter to only nodes with valid positions
  const validNodes = existingNodes.filter(
    (n): n is { position: { x: number; y: number } } =>
      n.position !== undefined &&
      typeof n.position.x === 'number' &&
      typeof n.position.y === 'number'
  );

  // Check if a position overlaps with any existing node or already-placed new node
  const isOverlapping = (x: number, y: number, placedPositions: { x: number; y: number }[]) => {
    const allPositions = [...validNodes.map(n => n.position), ...placedPositions];
    for (const pos of allPositions) {
      const overlapX = Math.abs(x - pos.x) < NODE_WIDTH + SPACING;
      const overlapY = Math.abs(y - pos.y) < NODE_HEIGHT + SPACING;
      if (overlapX && overlapY) return true;
    }
    return false;
  };

  // Spiral outward from target position to find free spots
  for (let i = 0; i < count; i++) {
    let found = false;
    let radius = 0;
    const maxRadius = 20; // Max search radius in grid units

    while (!found && radius <= maxRadius) {
      // Try positions in a spiral pattern
      for (let dx = -radius; dx <= radius && !found; dx++) {
        for (let dy = -radius; dy <= radius && !found; dy++) {
          // Only check positions on the current ring
          if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) continue;

          const x = startX + dx * (NODE_WIDTH + SPACING);
          const y = startY + dy * (NODE_HEIGHT + SPACING);

          if (!isOverlapping(x, y, positions)) {
            positions.push({ x, y });
            found = true;
          }
        }
      }
      radius++;
    }

    // Fallback if no free position found
    if (!found) {
      positions.push({
        x: startX + i * (NODE_WIDTH + SPACING),
        y: startY,
      });
    }
  }

  return positions;
}

export function NewSessionModal({
  open,
  onClose,
  existingSession,
  existingNodeId,
}: NewSessionModalProps) {
  const {
    agents,
    addNode,
    addSession,
    updateSession,
    sessions,
    nodes,
    launchCwd,
    recentWorkingDirectories,
    rememberWorkingDirectory,
    newSessionInitialPrompt,
    setNewSessionInitialPrompt,
  } = useStore();

  // Get ReactFlow instance to access viewport
  const reactFlowInstance = useReactFlow();

  const isReplacing = !!existingSession;

  const recentDirectoryOptions = Array.from(
    new Set([
      ...recentWorkingDirectories,
      ...Array.from(sessions.values())
        .sort(
          (first, second) =>
            new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime()
        )
        .map((session) => session.originalCwd || session.cwd)
        .filter((directory) => directory.trim().length > 0),
      ...(launchCwd ? [launchCwd] : []),
    ])
  ).slice(0, MAX_RECENT_DIRECTORIES);

  // Form state
  const [selectedAgent, setSelectedAgent] = useState<Agent | null>(null);
  const [cwd, setCwd] = useState("");
  const [customName, setCustomName] = useState("");
  const [commandArgs, setCommandArgs] = useState("");
  const [initialPrompt, setInitialPrompt] = useState("");
  const [count, setCount] = useState(1);

  // Tab state
  const [activeTab, setActiveTab] = useState<TabType>("blank");

  // Linear state
  const [linearConfigured, setLinearConfigured] = useState<boolean | null>(null);
  const [tickets, setTickets] = useState<LinearTicket[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTicket, setSelectedTicket] = useState<LinearTicket | null>(null);
  const [branchName, setBranchName] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [createWorktree, setCreateWorktree] = useState(true);

  // Multi-repo detection state
  const [detectedRepos, setDetectedRepos] = useState<DetectedRepo[]>([]);
  const [selectedRepoPaths, setSelectedRepoPaths] = useState<Set<string>>(new Set());
  const [multiRepoMode, setMultiRepoMode] = useState<'current' | 'main'>('main');
  const [scanningRepos, setScanningRepos] = useState(false);

  // Directory picker state
  const [showDirPicker, setShowDirPicker] = useState(false);
  const [dirBrowsePath, setDirBrowsePath] = useState("");
  const [dirBrowseParent, setDirBrowseParent] = useState<string | null>(null);
  const [dirBrowseDirs, setDirBrowseDirs] = useState<{ name: string; path: string }[]>([]);
  const [dirBrowseLoading, setDirBrowseLoading] = useState(false);
  const [dirBrowseError, setDirBrowseError] = useState<string | null>(null);

  // GitHub state
  const [githubRepoUrl, setGithubRepoUrl] = useState("");
  const [githubIssues, setGithubIssues] = useState<GitHubIssue[]>([]);
  const [githubLoading, setGithubLoading] = useState(false);
  const [githubError, setGithubError] = useState<string | null>(null);
  const [selectedGithubIssue, setSelectedGithubIssue] = useState<GitHubIssue | null>(null);

  // Track if we've initialized for this modal open
  const [initialized, setInitialized] = useState(false);

  // Reset form when modal opens (only once per open)
  useEffect(() => {
    if (open && !initialized) {
      if (existingSession) {
        // Pre-fill from existing session — use originalCwd (mother repo) when available
        // to avoid pre-filling the worktree path as the working directory
        const agent = agents.find((a) => a.id === existingSession.agentId);
        setSelectedAgent(agent || null);
        setCwd(existingSession.originalCwd || existingSession.cwd);
        setCustomName(existingSession.customName || "");
        setCommandArgs(defaultArgsFor(agent?.id, existingSession.command));
        setInitialPrompt(newSessionInitialPrompt);
        setCount(1);
      } else {
        setSelectedAgent(null);
        setCwd(agentWorkingDirectory());
        setCustomName("");
        setCommandArgs("");
        setInitialPrompt(newSessionInitialPrompt);
        setCount(1);
      }
      setNewSessionInitialPrompt("");
      setActiveTab("blank");
      setSelectedTicket(null);
      setSearchQuery("");
      setTickets([]);
      setTicketsError(null);
      // Reset GitHub state
      setSelectedGithubIssue(null);
      setGithubIssues([]);
      setGithubError(null);
      setDetectedRepos([]);
      setSelectedRepoPaths(new Set());
      setMultiRepoMode('main');
      setInitialized(true);

      // Scan for repos in the effective working directory — prefer originalCwd to avoid scanning worktree dirs
      const effectiveCwd = existingSession?.originalCwd || existingSession?.cwd || launchCwd;
      if (effectiveCwd) {
        scanForRepos(effectiveCwd);
      }

      // Check Linear config
      fetch("/api/linear/config")
        .then((res) => res.json())
        .then((config) => {
          setLinearConfigured(config.hasApiKey);
          setBaseBranch(config.defaultBaseBranch || "main");
          setCreateWorktree(config.createWorktree ?? true);
        })
        .catch(() => setLinearConfigured(false));
    } else if (!open) {
      // Reset flags when modal closes
      setInitialized(false);
      setLinearConfigured(null);
    }
  }, [open, initialized, existingSession, agents, newSessionInitialPrompt, setNewSessionInitialPrompt]);

  // Load tickets when switching to linear tab
  useEffect(() => {
    if (activeTab === "linear" && linearConfigured === true && !ticketsLoading && tickets.length === 0 && !ticketsError) {
      loadMyTickets();
    }
  }, [activeTab, linearConfigured]);

  // Generate branch name from ticket (Linear or GitHub)
  useEffect(() => {
    if (selectedTicket) {
      const slug = selectedTicket.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40);
      setBranchName(`${selectedTicket.identifier.toLowerCase()}/${slug}`);
    } else if (selectedGithubIssue) {
      const slug = selectedGithubIssue.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40);
      setBranchName(`issue-${selectedGithubIssue.number}/${slug}`);
    }
  }, [selectedTicket, selectedGithubIssue]);

  // Directory browsing
  const browsePath = async (path?: string) => {
    setDirBrowseLoading(true);
    setDirBrowseError(null);
    try {
      const url = path ? `/api/browse?path=${encodeURIComponent(path)}` : "/api/browse";
      const res = await fetch(url);
      const data = await res.json();
      if (data.error) {
        setDirBrowseError(data.error);
      } else {
        setDirBrowsePath(data.current);
        setDirBrowseParent(data.parent);
        setDirBrowseDirs(data.directories);
      }
    } catch (e: any) {
      setDirBrowseError(e.message);
    } finally {
      setDirBrowseLoading(false);
    }
  };

  const openDirPicker = () => {
    setShowDirPicker(true);
    browsePath(cwd || launchCwd);
  };

  const scanForRepos = async (path: string) => {
    setScanningRepos(true);
    try {
      const res = await fetch(`/api/scan-repos?path=${encodeURIComponent(path)}`);
      if (res.ok) {
        const { repos } = await res.json();
        setDetectedRepos(repos || []);
        // Auto-select all repos by default
        setSelectedRepoPaths(new Set((repos || []).map((r: DetectedRepo) => r.path)));
      } else {
        setDetectedRepos([]);
        setSelectedRepoPaths(new Set());
      }
    } catch {
      setDetectedRepos([]);
      setSelectedRepoPaths(new Set());
    } finally {
      setScanningRepos(false);
    }
  };

  const selectDirectory = (path: string) => {
    setCwd(path);
    rememberWorkingDirectory(path);
    setShowDirPicker(false);
    // Scan for repos in the selected directory
    scanForRepos(path);
  };

  const loadMyTickets = async () => {
    setTicketsLoading(true);
    setTicketsError(null);
    try {
      const res = await fetch("/api/linear/tickets");
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to load tickets");
      }
      const data = await res.json();
      setTickets(data);
    } catch (e: any) {
      setTicketsError(e.message);
    } finally {
      setTicketsLoading(false);
    }
  };

  const searchTickets = async (query: string) => {
    if (!query.trim()) {
      loadMyTickets();
      return;
    }
    setTicketsLoading(true);
    setTicketsError(null);
    try {
      const res = await fetch(`/api/linear/search?q=${encodeURIComponent(query)}`);
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Search failed");
      }
      const data = await res.json();
      setTickets(data);
    } catch (e: any) {
      setTicketsError(e.message);
    } finally {
      setTicketsLoading(false);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    searchTickets(searchQuery);
  };

  // GitHub functions
  const loadGithubIssues = async (repoUrl: string) => {
    if (!repoUrl.trim()) return;
    setGithubLoading(true);
    setGithubError(null);
    try {
      const res = await fetch(`/api/github/issues?repoUrl=${encodeURIComponent(repoUrl)}`);
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to load issues");
      }
      const data = await res.json();
      setGithubIssues(data);
    } catch (e: any) {
      setGithubError(e.message);
    } finally {
      setGithubLoading(false);
    }
  };

  const handleGithubRepoSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadGithubIssues(githubRepoUrl);
  };

  const handleClose = () => {
    onClose();
  };

  const handleCreate = () => {
    if (!selectedAgent) return;

    const workingDir = cwd || (isReplacing ? existingSession?.cwd : null) || launchCwd;
    if (workingDir) rememberWorkingDirectory(workingDir);
    const fullCommand = selectedAgent.command
      ? (commandArgs ? `${selectedAgent.command} ${commandArgs}` : selectedAgent.command)
      : commandArgs;
    const starterPrompt = initialPrompt.trim();

    const selectedReposList = detectedRepos.filter(r => selectedRepoPaths.has(r.path));
    const isMultiRepo = createWorktree && selectedReposList.length > 1;
    const effectiveWorkingDir = workingDir;
    const multiRepoParams = isMultiRepo ? {
      multiRepoMode,
      additionalRepos: selectedReposList
        .map(r => ({ name: r.name, path: r.path, defaultBranch: r.defaultBranch })),
    } : {};

    // Close modal immediately so the UI stays responsive
    handleClose();

    if (isReplacing && existingSession && existingNodeId) {
      // Show creating state on the existing node
      updateSession(existingNodeId, { status: "creating" });

      // Fire replacement in the background
      (async () => {
        try {
          await fetch(`/api/sessions/${existingSession.sessionId}`, { method: "DELETE" });

          const res = await fetch("/api/sessions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              agentId: selectedAgent.id,
              agentName: selectedAgent.name,
              command: fullCommand,
              cwd: effectiveWorkingDir,
              nodeId: existingNodeId,
              customName: customName || existingSession.customName,
              customColor: existingSession.customColor,
              initialPrompt: starterPrompt || undefined,
              ...(createWorktree && branchName && {
                branchName,
                baseBranch,
                createWorktree,
                ...multiRepoParams,
              }),
              ...(selectedTicket && {
                ticketId: selectedTicket.identifier,
                ticketTitle: selectedTicket.title,
                ticketUrl: selectedTicket.url,
              }),
              ...(selectedGithubIssue && {
                ticketId: `#${selectedGithubIssue.number}`,
                ticketTitle: selectedGithubIssue.title,
                ticketUrl: selectedGithubIssue.url,
              }),
            }),
          });

          if (res.ok) {
            const { sessionId: newSessionId, gitBranch, cwd: newCwd } = await res.json();
            updateSession(existingNodeId, {
              sessionId: newSessionId,
              agentId: selectedAgent.id,
              agentName: selectedAgent.name,
              command: fullCommand,
              cwd: newCwd || effectiveWorkingDir,
              status: "idle",
              isRestored: false,
              ticketId: selectedTicket?.identifier || (selectedGithubIssue ? `#${selectedGithubIssue.number}` : undefined),
              ticketTitle: selectedTicket?.title || selectedGithubIssue?.title,
              gitBranch: gitBranch || branchName || undefined,
            });
            useStore.getState().setWorkspaceView(existingNodeId, startingViewFor(selectedAgent.id));
            useStore.getState().openSessionInFocus(existingNodeId);
          } else {
            updateSession(existingNodeId, { status: "error" });
          }
        } catch (error) {
          console.error("Failed to create session:", error);
          updateSession(existingNodeId, { status: "error" });
        }
      })();
    } else {
      // Creating new agent(s) — add nodes immediately with "creating" status
      const viewport = reactFlowInstance.getViewport();
      const viewportBounds = document.querySelector('.react-flow')?.getBoundingClientRect();
      const viewportWidth = viewportBounds?.width || window.innerWidth;
      const viewportHeight = viewportBounds?.height || window.innerHeight;

      const centerX = (-viewport.x + viewportWidth / 2) / viewport.zoom;
      const centerY = (-viewport.y + viewportHeight / 2) / viewport.zoom;

      const freePositions = findFreePosition(centerX, centerY, nodes, count);

      for (let i = 0; i < count; i++) {
        const nodeId = `node-${Date.now()}-${i}`;
        const selectedColor = getAgentAccentColor(selectedAgent.id, selectedAgent.color);
        const agentName = count > 1
          ? `${customName || selectedAgent.name} ${i + 1}`
          : customName || selectedAgent.name;
        const placeholderSessionId = `pending-${nodeId}`;

        const { x, y } = freePositions[i];

        // Add node and session immediately with "creating" status
        addNode({
          id: nodeId,
          type: "agent",
          position: { x, y },
          data: {
            label: agentName,
            agentId: selectedAgent.id,
            color: selectedColor,
            icon: selectedAgent.icon,
            sessionId: placeholderSessionId,
          },
        });

        addSession(nodeId, {
          id: nodeId,
          sessionId: placeholderSessionId,
          agentId: selectedAgent.id,
          agentName: selectedAgent.name,
          command: fullCommand,
          color: selectedColor,
          createdAt: new Date().toISOString(),
          cwd: effectiveWorkingDir || "",
          gitBranch: branchName || undefined,
          status: "creating",
          customName: count > 1 ? agentName : customName || undefined,
          ticketId: i === 0 ? (selectedTicket?.identifier || (selectedGithubIssue ? `#${selectedGithubIssue.number}` : undefined)) : undefined,
          ticketTitle: i === 0 ? (selectedTicket?.title || selectedGithubIssue?.title) : undefined,
        });

        // Fire the session creation in the background
        const agentIndex = i;
        (async () => {
          try {
            const res = await fetch("/api/sessions", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                agentId: selectedAgent.id,
                agentName: selectedAgent.name,
              command: fullCommand,
              cwd: effectiveWorkingDir,
              nodeId,
              customName: count > 1 ? agentName : customName || undefined,
                initialPrompt: starterPrompt || undefined,
                ...(agentIndex === 0 && createWorktree && branchName && {
                  branchName,
                  baseBranch,
                  createWorktree,
                  ...multiRepoParams,
                }),
                ...(agentIndex === 0 && selectedTicket && {
                  ticketId: selectedTicket.identifier,
                  ticketTitle: selectedTicket.title,
                  ticketUrl: selectedTicket.url,
                }),
                ...(agentIndex === 0 && selectedGithubIssue && {
                  ticketId: `#${selectedGithubIssue.number}`,
                  ticketTitle: selectedGithubIssue.title,
                  ticketUrl: selectedGithubIssue.url,
                }),
              }),
            });

            if (res.ok) {
              const { sessionId, gitBranch, cwd: newCwd, launchCheckpoint } = await res.json();
              updateSession(nodeId, {
                sessionId,
                cwd: newCwd || effectiveWorkingDir,
                gitBranch: gitBranch || branchName || undefined,
                launchCheckpoint,
                status: "idle",
              });
              useStore.getState().setWorkspaceView(nodeId, startingViewFor(selectedAgent.id));
              useStore.getState().openSessionInFocus(nodeId);
            } else {
              updateSession(nodeId, { status: "error" });
            }
          } catch (error) {
            console.error("Failed to create session:", error);
            updateSession(nodeId, { status: "error" });
          }
        })();
      }
    }
  };

  const priorityColors: Record<number, string> = {
    0: "#6B7280",
    1: "#EF4444",
    2: "#D97652",
    3: "#FBBF24",
    4: "#22C55E",
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleClose}
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none"
          >
            <div className="pointer-events-auto w-full max-w-lg mx-4">
              <div className="rounded-xl bg-surface border border-border shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
                {/* Header */}
                <div className="px-5 py-4 border-b border-border flex items-center justify-between flex-shrink-0">
                  <h2 className="pane-heading text-base text-white">
                    {isReplacing ? "New Session" : "New Agent"}
                  </h2>
                  <button
                    onClick={handleClose}
                    className="w-7 h-7 rounded flex items-center justify-center text-zinc-500 hover:text-white hover:bg-surface-active transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Tabs */}
                <div className="px-5 pt-4 flex gap-2 flex-shrink-0">
                  <button
                    onClick={() => {
                      setActiveTab("blank");
                      setSelectedTicket(null);
                      setSelectedGithubIssue(null);
                    }}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                      activeTab === "blank"
                        ? "bg-white text-canvas"
                        : "text-zinc-400 hover:text-white hover:bg-surface-active"
                    }`}
                  >
                    Blank
                  </button>
                  <button
                    onClick={() => {
                      setActiveTab("linear");
                      setSelectedGithubIssue(null);
                    }}
                    disabled={linearConfigured === false}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5 ${
                      activeTab === "linear"
                        ? "bg-indigo-600 text-white"
                        : linearConfigured === false
                        ? "text-zinc-600 cursor-not-allowed"
                        : "text-zinc-400 hover:text-white hover:bg-surface-active"
                    }`}
                  >
                    <Ticket className="w-3.5 h-3.5" />
                    Linear
                  </button>
                  <button
                    onClick={() => {
                      setActiveTab("github");
                      setSelectedTicket(null);
                    }}
                    className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5 ${
                      activeTab === "github"
                        ? "bg-zinc-700 text-white"
                        : "text-zinc-400 hover:text-white hover:bg-surface-active"
                    }`}
                  >
                    <Github className="w-3.5 h-3.5" />
                    GitHub
                  </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-5 space-y-4">
                  {/* Agent selection (only for new agents) */}
                  {!isReplacing && (
                    <div className="space-y-2">
                      <label className="text-xs text-zinc-500">Select Agent</label>
                      <div className="grid grid-cols-3 gap-2">
                        {agents.map((agent) => {
                          const isSelected = selectedAgent?.id === agent.id;
                          const displayColor = getAgentAccentColor(agent.id, agent.color);
                          const useBrandOnly = BRAND_AGENTS.includes(agent.id);
                          return (
                            <button
                              key={agent.id}
                              onClick={() => {
                                setSelectedAgent(agent);
                                setCommandArgs(defaultArgsFor(agent.id));
                              }}
                              className={`group relative rounded-md border p-3 transition-all ${
                                useBrandOnly ? "text-center" : "text-left"
                              } ${
                                isSelected
                                  ? "border-zinc-200/40 bg-surface-active"
                                  : "border-border hover:border-zinc-600 hover:bg-surface-hover"
                              }`}
                              aria-label={`${agent.name}: ${agent.description}`}
                              title={`${agent.name}: ${agent.description}`}
                            >
                              <div
                                className={`relative rounded-md flex items-center justify-center ${
                                  useBrandOnly ? "mx-auto h-14 w-14" : "mb-2 h-8 w-8"
                                }`}
                                style={{ backgroundColor: useBrandOnly ? "transparent" : `${displayColor}18` }}
                              >
                                <AgentIcon
                                  agentId={agent.id}
                                  iconId={agent.icon}
                                  className={useBrandOnly ? "h-12 w-12" : "h-4 w-4"}
                                  style={{ color: displayColor }}
                                />
                                <span
                                  className="absolute bottom-1 right-1 h-2.5 w-2.5 rounded-full border border-canvas-dark"
                                  style={{ backgroundColor: displayColor }}
                                />
                              </div>
                              {useBrandOnly ? (
                                <>
                                  <span className="mt-2 block text-xs font-medium text-zinc-200">
                                    {agent.name}
                                  </span>
                                  <span className="mt-1 block min-h-[1.5rem] text-[10px] leading-snug text-zinc-500 opacity-0 transition-all duration-150 group-hover:text-zinc-300 group-hover:opacity-100 group-focus-visible:text-zinc-300 group-focus-visible:opacity-100">
                                    {agent.description}
                                  </span>
                                </>
                              ) : (
                                <>
                                  <h3 className="text-sm font-medium text-white">{agent.name}</h3>
                                  <p className="text-[10px] text-zinc-500 mt-0.5">{agent.description}</p>
                                </>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Gemini model choice */}
                  {selectedAgent?.id === "gemini" && (
                    <div className="space-y-2">
                      <label id="gemini-model-label" className="text-xs text-zinc-500">Gemini model</label>
                      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby="gemini-model-label">
                        {GEMINI_MODELS.map((model) => {
                          const isSelected = geminiModelFromArgs(commandArgs) === model.id;
                          return (
                            <button
                              key={model.id}
                              type="button"
                              role="radio"
                              aria-checked={isSelected}
                              onClick={() => setCommandArgs(withGeminiModel(commandArgs, model.id))}
                              className={`rounded-md border p-3 text-left transition-all ${
                                isSelected
                                  ? "border-zinc-200/40 bg-surface-active"
                                  : "border-border hover:border-zinc-600 hover:bg-surface-hover"
                              }`}
                            >
                              <span className="flex items-center gap-1.5 text-sm font-medium text-white">
                                <AgentIcon agentId="gemini" className="h-3.5 w-3.5" />
                                {model.label}
                              </span>
                              <span className="mt-1 block text-[10px] leading-snug text-zinc-500">{model.description}</span>
                              <span className="mt-1.5 block font-mono text-[10px] text-zinc-600">{model.id}</span>
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[10px] leading-snug text-zinc-600">
                        Uses your Gemini CLI key, which needs a paid Google plan for Neon and Carbon.
                      </p>
                    </div>
                  )}

                  {/* Linear ticket selection */}
                  {activeTab === "linear" && (
                    <div className="space-y-3">
                      {!selectedTicket ? (
                        <>
                          {/* Search */}
                          <form onSubmit={handleSearch} className="flex gap-2">
                            <div className="relative flex-1">
                              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                              <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Search tickets..."
                                className="w-full pl-9 pr-3 py-2 rounded-md bg-canvas border border-border text-white text-sm placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => loadMyTickets()}
                              disabled={ticketsLoading}
                              className="px-3 py-2 rounded-md bg-canvas border border-border text-zinc-400 hover:text-white hover:bg-surface-active disabled:opacity-50 transition-colors"
                              title="Refresh tickets"
                            >
                              <RefreshCw className={`w-4 h-4 ${ticketsLoading ? "animate-spin" : ""}`} />
                            </button>
                          </form>

                          {/* Ticket list */}
                          <div className="max-h-48 overflow-y-auto rounded-md border border-border">
                            {ticketsLoading ? (
                              <div className="p-6 text-center">
                                <Loader2 className="w-5 h-5 text-zinc-500 animate-spin mx-auto" />
                              </div>
                            ) : ticketsError ? (
                              <div className="p-4 text-center">
                                <AlertCircle className="w-5 h-5 text-red-500 mx-auto mb-1" />
                                <p className="text-xs text-red-400">{ticketsError}</p>
                              </div>
                            ) : tickets.length === 0 ? (
                              <div className="p-6 text-center text-zinc-500 text-sm">
                                No tickets found
                              </div>
                            ) : (
                              tickets.map((ticket) => (
                                <button
                                  key={ticket.id}
                                  onClick={() => setSelectedTicket(ticket)}
                                  className="w-full p-3 hover:bg-canvas text-left transition-colors flex items-start gap-2 border-b border-border last:border-b-0"
                                >
                                  <div
                                    className="w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0"
                                    style={{ backgroundColor: priorityColors[ticket.priority] || "#6B7280" }}
                                  />
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 mb-0.5">
                                      <span className="text-[10px] font-mono text-indigo-400">
                                        {ticket.identifier}
                                      </span>
                                      <span
                                        className="px-1.5 py-0.5 rounded text-[9px] font-medium"
                                        style={{
                                          backgroundColor: `${ticket.state.color}20`,
                                          color: ticket.state.color,
                                        }}
                                      >
                                        {ticket.state.name}
                                      </span>
                                    </div>
                                    <p className="text-xs text-white truncate">{ticket.title}</p>
                                  </div>
                                </button>
                              ))
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          {/* Selected ticket */}
                          <div className="p-3 rounded-lg bg-indigo-500/10 border border-indigo-500/20">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-xs font-mono font-semibold text-indigo-400">
                                {selectedTicket.identifier}
                              </span>
                              <button
                                onClick={() => setSelectedTicket(null)}
                                className="text-[10px] text-zinc-500 hover:text-white"
                              >
                                Change
                              </button>
                            </div>
                            <p className="text-sm text-white">{selectedTicket.title}</p>
                          </div>

                          {/* Branch options */}
                          <div>
                            <label className="text-xs text-zinc-500 flex items-center gap-1 mb-1.5">
                              <GitBranch className="w-3 h-3" />
                              Branch name
                            </label>
                            <input
                              type="text"
                              value={branchName}
                              onChange={(e) => setBranchName(e.target.value)}
                              className="w-full px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm font-mono placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors"
                            />
                          </div>

                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={createWorktree}
                              onChange={(e) => setCreateWorktree(e.target.checked)}
                              className="w-4 h-4 rounded border-zinc-600 bg-canvas text-indigo-600 focus:ring-indigo-500 focus:ring-offset-0"
                            />
                            <span className="text-sm text-zinc-300">Create git worktree</span>
                          </label>

                          {createWorktree && (
                            <div className="space-y-2">
                              <label className="text-xs text-zinc-500 mb-1 block">Branch off from</label>
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="radio"
                                  name="linear-worktree-base"
                                  checked={multiRepoMode === 'main'}
                                  onChange={() => setMultiRepoMode('main')}
                                  className="w-3.5 h-3.5 text-indigo-600 bg-canvas border-zinc-600"
                                />
                                <span className="text-sm text-zinc-300">A specific base branch</span>
                              </label>
                              {multiRepoMode === 'main' && (
                                <input
                                  type="text"
                                  value={baseBranch}
                                  onChange={(e) => setBaseBranch(e.target.value)}
                                  placeholder="main"
                                  className="w-full px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm font-mono placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors ml-5"
                                  style={{ width: 'calc(100% - 1.25rem)' }}
                                />
                              )}
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="radio"
                                  name="linear-worktree-base"
                                  checked={multiRepoMode === 'current'}
                                  onChange={() => setMultiRepoMode('current')}
                                  className="w-3.5 h-3.5 text-indigo-600 bg-canvas border-zinc-600"
                                />
                                <div>
                                  <span className="text-sm text-zinc-300">Each repo's current branch</span>
                                  {detectedRepos.length > 0 && (
                                    <p className="text-[10px] text-zinc-600">
                                      {detectedRepos.filter(r => selectedRepoPaths.has(r.path)).map(r => `${r.name}: ${r.branch}`).join(', ')}
                                    </p>
                                  )}
                                </div>
                              </label>
                            </div>
                          )}

                          {/* Multi-repo detection */}
                          {createWorktree && detectedRepos.length > 1 && (
                            <div className="rounded-md border border-indigo-500/30 bg-indigo-500/5 p-3 space-y-3">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  <p className="text-xs text-indigo-300 font-medium">
                                    Repos in {cwd.split("/").pop() || cwd}
                                  </p>
                                  {scanningRepos && <Loader2 className="w-3 h-3 text-indigo-400 animate-spin" />}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const allSelected = detectedRepos.every(r => selectedRepoPaths.has(r.path));
                                    setSelectedRepoPaths(allSelected ? new Set() : new Set(detectedRepos.map(r => r.path)));
                                  }}
                                  className="text-[10px] text-indigo-400 hover:text-indigo-300 transition-colors"
                                >
                                  {detectedRepos.every(r => selectedRepoPaths.has(r.path)) ? "Deselect all" : "Select all"}
                                </button>
                              </div>

                              <div className="space-y-1.5">
                                {detectedRepos.map((repo) => (
                                  <label key={repo.path} className="flex items-center gap-2 cursor-pointer group">
                                    <input
                                      type="checkbox"
                                      checked={selectedRepoPaths.has(repo.path)}
                                      onChange={(e) => {
                                        const next = new Set(selectedRepoPaths);
                                        if (e.target.checked) next.add(repo.path);
                                        else next.delete(repo.path);
                                        setSelectedRepoPaths(next);
                                      }}
                                      className="w-3.5 h-3.5 rounded border-zinc-600 bg-canvas text-indigo-600 focus:ring-indigo-500 focus:ring-offset-0"
                                    />
                                    <span className="text-sm text-zinc-300">{repo.name}</span>
                                    <span className="text-[10px] text-zinc-500 font-mono">{repo.branch}</span>
                                    {repo.dirty && (
                                      <span className="text-[10px] text-amber-400">modified</span>
                                    )}
                                  </label>
                                ))}
                              </div>

                              {detectedRepos.some(r => r.dirty && selectedRepoPaths.has(r.path)) && (
                                <p className="text-[10px] text-amber-400/70 flex items-center gap-1">
                                  <AlertCircle className="w-3 h-3" />
                                  Uncommitted changes will be stashed
                                </p>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* GitHub issue selection */}
                  {activeTab === "github" && (
                    <div className="space-y-3">
                      {!selectedGithubIssue ? (
                        <>
                          {/* Repo URL input */}
                          <form onSubmit={handleGithubRepoSubmit}>
                            <div className="space-y-2">
                              <label className="text-xs text-zinc-500">GitHub Repository URL</label>
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  value={githubRepoUrl}
                                  onChange={(e) => setGithubRepoUrl(e.target.value)}
                                  placeholder="https://github.com/owner/repo"
                                  className="flex-1 px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors font-mono"
                                />
                                <button
                                  type="submit"
                                  disabled={!githubRepoUrl.trim() || githubLoading}
                                  className="px-3 py-2 rounded-md bg-zinc-700 text-white text-sm font-medium hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                  {githubLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Load"}
                                </button>
                              </div>
                            </div>
                          </form>

                          {/* Issue list */}
                          {(githubIssues.length > 0 || githubError) && (
                            <div className="max-h-48 overflow-y-auto rounded-md border border-border">
                              {githubLoading ? (
                                <div className="p-6 text-center">
                                  <Loader2 className="w-5 h-5 text-zinc-500 animate-spin mx-auto" />
                                </div>
                              ) : githubError ? (
                                <div className="p-4 text-center">
                                  <AlertCircle className="w-5 h-5 text-red-500 mx-auto mb-1" />
                                  <p className="text-xs text-red-400">{githubError}</p>
                                </div>
                              ) : githubIssues.length === 0 ? (
                                <div className="p-6 text-center text-zinc-500 text-sm">
                                  No open issues found
                                </div>
                              ) : (
                                githubIssues.map((issue) => (
                                  <button
                                    key={issue.id}
                                    onClick={() => setSelectedGithubIssue(issue)}
                                    className="w-full p-3 hover:bg-canvas text-left transition-colors flex items-start gap-2 border-b border-border last:border-b-0"
                                  >
                                    <div className="w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0 bg-green-500" />
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center gap-2 mb-0.5">
                                        <span className="text-[10px] font-mono text-zinc-400">
                                          #{issue.number}
                                        </span>
                                        {issue.labels.slice(0, 2).map((label) => (
                                          <span
                                            key={label.name}
                                            className="px-1.5 py-0.5 rounded text-[9px] font-medium"
                                            style={{
                                              backgroundColor: `#${label.color}20`,
                                              color: `#${label.color}`,
                                            }}
                                          >
                                            {label.name}
                                          </span>
                                        ))}
                                      </div>
                                      <p className="text-xs text-white truncate">{issue.title}</p>
                                    </div>
                                  </button>
                                ))
                              )}
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          {/* Selected issue */}
                          <div className="p-3 rounded-lg bg-zinc-700/30 border border-zinc-600/30">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-xs font-mono font-semibold text-zinc-300">
                                #{selectedGithubIssue.number}
                              </span>
                              <button
                                onClick={() => setSelectedGithubIssue(null)}
                                className="text-[10px] text-zinc-500 hover:text-white"
                              >
                                Change
                              </button>
                            </div>
                            <p className="text-sm text-white">{selectedGithubIssue.title}</p>
                          </div>

                          {/* Branch options */}
                          <div>
                            <label className="text-xs text-zinc-500 flex items-center gap-1 mb-1.5">
                              <GitBranch className="w-3 h-3" />
                              Branch name
                            </label>
                            <input
                              type="text"
                              value={branchName}
                              onChange={(e) => setBranchName(e.target.value)}
                              className="w-full px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm font-mono placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors"
                            />
                          </div>

                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={createWorktree}
                              onChange={(e) => setCreateWorktree(e.target.checked)}
                              className="w-4 h-4 rounded border-zinc-600 bg-canvas text-indigo-600 focus:ring-indigo-500 focus:ring-offset-0"
                            />
                            <span className="text-sm text-zinc-300">Create git worktree</span>
                          </label>

                          {createWorktree && (
                            <div className="space-y-2">
                              <label className="text-xs text-zinc-500 mb-1 block">Branch off from</label>
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="radio"
                                  name="github-worktree-base"
                                  checked={multiRepoMode === 'current'}
                                  onChange={() => setMultiRepoMode('current')}
                                  className="w-3.5 h-3.5 text-indigo-600 bg-canvas border-zinc-600"
                                />
                                <div>
                                  <span className="text-sm text-zinc-300">Each repo's current branch</span>
                                  {detectedRepos.length > 0 && (
                                    <p className="text-[10px] text-zinc-600">
                                      {detectedRepos.filter(r => selectedRepoPaths.has(r.path)).map(r => `${r.name}: ${r.branch}`).join(', ')}
                                    </p>
                                  )}
                                </div>
                              </label>
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="radio"
                                  name="github-worktree-base"
                                  checked={multiRepoMode === 'main'}
                                  onChange={() => setMultiRepoMode('main')}
                                  className="w-3.5 h-3.5 text-indigo-600 bg-canvas border-zinc-600"
                                />
                                <span className="text-sm text-zinc-300">A specific base branch</span>
                              </label>
                              {multiRepoMode === 'main' && (
                                <input
                                  type="text"
                                  value={baseBranch}
                                  onChange={(e) => setBaseBranch(e.target.value)}
                                  placeholder="main"
                                  className="w-full px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm font-mono placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors ml-5"
                                  style={{ width: 'calc(100% - 1.25rem)' }}
                                />
                              )}
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="radio"
                                  name="github-worktree-base"
                                  checked={multiRepoMode === 'current'}
                                  onChange={() => setMultiRepoMode('current')}
                                  className="w-3.5 h-3.5 text-indigo-600 bg-canvas border-zinc-600"
                                />
                                <div>
                                  <span className="text-sm text-zinc-300">Each repo's current branch</span>
                                  {detectedRepos.length > 0 && (
                                    <p className="text-[10px] text-zinc-600">
                                      {detectedRepos.filter(r => selectedRepoPaths.has(r.path)).map(r => `${r.name}: ${r.branch}`).join(', ')}
                                    </p>
                                  )}
                                </div>
                              </label>
                            </div>
                          )}

                          {/* Multi-repo detection */}
                          {createWorktree && detectedRepos.length > 1 && (
                            <div className="rounded-md border border-zinc-600/30 bg-zinc-700/20 p-3 space-y-3">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  <p className="text-xs text-zinc-300 font-medium">
                                    Repos in {cwd.split("/").pop() || cwd}
                                  </p>
                                  {scanningRepos && <Loader2 className="w-3 h-3 text-zinc-400 animate-spin" />}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const allSelected = detectedRepos.every(r => selectedRepoPaths.has(r.path));
                                    setSelectedRepoPaths(allSelected ? new Set() : new Set(detectedRepos.map(r => r.path)));
                                  }}
                                  className="text-[10px] text-zinc-400 hover:text-zinc-300 transition-colors"
                                >
                                  {detectedRepos.every(r => selectedRepoPaths.has(r.path)) ? "Deselect all" : "Select all"}
                                </button>
                              </div>

                              <div className="space-y-1.5">
                                {detectedRepos.map((repo) => (
                                  <label key={repo.path} className="flex items-center gap-2 cursor-pointer group">
                                    <input
                                      type="checkbox"
                                      checked={selectedRepoPaths.has(repo.path)}
                                      onChange={(e) => {
                                        const next = new Set(selectedRepoPaths);
                                        if (e.target.checked) next.add(repo.path);
                                        else next.delete(repo.path);
                                        setSelectedRepoPaths(next);
                                      }}
                                      className="w-3.5 h-3.5 rounded border-zinc-600 bg-canvas text-indigo-600 focus:ring-indigo-500 focus:ring-offset-0"
                                    />
                                    <span className="text-sm text-zinc-300">{repo.name}</span>
                                    <span className="text-[10px] text-zinc-500 font-mono">{repo.branch}</span>
                                    {repo.dirty && (
                                      <span className="text-[10px] text-amber-400">modified</span>
                                    )}
                                  </label>
                                ))}
                              </div>

                              {detectedRepos.some(r => r.dirty && selectedRepoPaths.has(r.path)) && (
                                <p className="text-[10px] text-amber-400/70 flex items-center gap-1">
                                  <AlertCircle className="w-3 h-3" />
                                  Uncommitted changes will be stashed
                                </p>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* Name & Count (only for new agents) */}
                  {!isReplacing && (
                    <div className="flex gap-3">
                      <div className="flex-1 space-y-2">
                        <label className="text-xs text-zinc-500">Name (auto-named from first prompt)</label>
                        <input
                          type="text"
                          value={customName}
                          onChange={(e) => setCustomName(e.target.value)}
                          placeholder={selectedAgent?.name || "My Agent"}
                          className="w-full px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors"
                        />
                      </div>
                      <div className="w-28 space-y-2">
                        <label className="text-xs text-zinc-500">Count</label>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => setCount(Math.max(1, count - 1))}
                            className="w-8 h-9 rounded-md bg-canvas border border-border text-zinc-400 hover:text-white hover:bg-surface-active transition-colors flex items-center justify-center"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <input
                            type="number"
                            value={count}
                            onChange={(e) =>
                              setCount(Math.max(1, Math.min(20, parseInt(e.target.value) || 1)))
                            }
                            min={1}
                            max={20}
                            className="w-10 h-9 rounded-md bg-canvas border border-border text-white text-sm text-center focus:outline-none focus:border-zinc-500 transition-colors [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                          <button
                            onClick={() => setCount(Math.min(20, count + 1))}
                            className="w-8 h-9 rounded-md bg-canvas border border-border text-zinc-400 hover:text-white hover:bg-surface-active transition-colors flex items-center justify-center"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Starter prompt */}
                  <div className="space-y-2">
                    <label className="text-xs text-zinc-500">Starter prompt</label>
                    <textarea
                      value={initialPrompt}
                      onChange={(event) => setInitialPrompt(event.target.value)}
                      rows={5}
                      placeholder="Optional first message to send after the agent starts..."
                      className="w-full resize-y rounded-md bg-canvas border border-border px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors"
                    />
                  </div>

                  {/* Command arguments */}
                  <div className="space-y-2">
                    <label className="text-xs text-zinc-500 flex items-center gap-1.5">
                      <Terminal className="w-3 h-3" />
                      {selectedAgent?.command ? "Arguments (optional)" : "Command"}
                    </label>
                    <input
                      type="text"
                      value={commandArgs}
                      onChange={(e) => setCommandArgs(e.target.value)}
                      placeholder={selectedAgent?.command ? "e.g. --model opus or --resume" : "Select an agent first"}
                      className="w-full px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors font-mono"
                    />
                    {selectedAgent && (selectedAgent.command || commandArgs) && (
                      <p className="text-[10px] text-zinc-600 font-mono">
                        {selectedAgent.command}{selectedAgent.command && commandArgs ? " " : ""}{commandArgs}
                      </p>
                    )}
                  </div>

                  {/* Working directory */}
                  <div className="space-y-2">
                    <label className="text-xs text-zinc-500 flex items-center gap-1.5">
                      <FolderOpen className="w-3 h-3" />
                      Working Directory
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={cwd}
                        onChange={(e) => setCwd(e.target.value)}
                        onBlur={() => { if (cwd) scanForRepos(cwd); }}
                        placeholder={existingSession?.cwd || launchCwd || "~/"}
                        className="flex-1 px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors font-mono"
                      />
                      <button
                        type="button"
                        onClick={openDirPicker}
                        className="px-3 py-2 rounded-md bg-canvas border border-border text-zinc-400 hover:text-white hover:bg-surface-active transition-colors"
                        title="Browse directories"
                      >
                        <FolderOpen className="w-4 h-4" />
                      </button>
                    </div>

                    {recentDirectoryOptions.length > 0 && (
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[10px] text-zinc-600 flex-shrink-0">Recent</span>
                        <div className="flex flex-wrap gap-1.5 min-w-0">
                          {recentDirectoryOptions.map((directory) => {
                            const isSelected = cwd === directory;
                            return (
                              <button
                                key={directory}
                                type="button"
                                onClick={() => {
                                  setCwd(directory);
                                  rememberWorkingDirectory(directory);
                                  scanForRepos(directory);
                                }}
                                className={`inline-flex max-w-40 items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                                  isSelected
                                    ? "border-zinc-500/70 bg-surface-active text-zinc-200"
                                    : "border-border bg-canvas text-zinc-500 hover:border-zinc-600 hover:text-zinc-300"
                                }`}
                                title={directory}
                                aria-label={`Use recent directory ${directory}`}
                              >
                                <FolderOpen className="w-3 h-3 flex-shrink-0" />
                                <span className="truncate">{getDirectoryName(directory)}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Directory picker inline panel */}
                    {showDirPicker && (
                      <div className="rounded-md border border-border bg-canvas overflow-hidden">
                        {/* Current path header */}
                        <div className="px-3 py-2 bg-surface border-b border-border flex items-center justify-between">
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            {dirBrowseParent && (
                              <button
                                onClick={() => browsePath(dirBrowseParent)}
                                className="p-1 rounded hover:bg-surface-active text-zinc-400 hover:text-white transition-colors flex-shrink-0"
                                title="Go up"
                              >
                                <ArrowUp className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              onClick={() => browsePath("~")}
                              className="p-1 rounded hover:bg-surface-active text-zinc-400 hover:text-white transition-colors flex-shrink-0"
                              title="Home directory"
                            >
                              <Home className="w-4 h-4" />
                            </button>
                            <span className="text-xs font-mono text-zinc-400 truncate" title={dirBrowsePath}>
                              {dirBrowsePath}
                            </span>
                          </div>
                          <button
                            onClick={() => setShowDirPicker(false)}
                            className="p-1 rounded hover:bg-surface-active text-zinc-500 hover:text-white transition-colors flex-shrink-0 ml-2"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>

                        {/* Directory list */}
                        <div className="max-h-40 overflow-y-auto">
                          {dirBrowseLoading ? (
                            <div className="p-4 text-center">
                              <Loader2 className="w-4 h-4 text-zinc-500 animate-spin mx-auto" />
                            </div>
                          ) : dirBrowseError ? (
                            <div className="p-3 text-center">
                              <AlertCircle className="w-4 h-4 text-red-500 mx-auto mb-1" />
                              <p className="text-xs text-red-400">{dirBrowseError}</p>
                            </div>
                          ) : dirBrowseDirs.length === 0 ? (
                            <div className="p-4 text-center text-zinc-500 text-xs">
                              No subdirectories
                            </div>
                          ) : (
                            dirBrowseDirs.map((dir) => (
                              <div
                                key={dir.path}
                                className="flex items-center border-b border-border last:border-b-0"
                              >
                                <button
                                  onClick={() => browsePath(dir.path)}
                                  className="flex-1 flex items-center gap-2 px-3 py-2 hover:bg-surface-active transition-colors text-left"
                                >
                                  <FolderOpen className="w-4 h-4 text-zinc-500 flex-shrink-0" />
                                  <span className="text-sm text-white truncate">{dir.name}</span>
                                </button>
                                <button
                                  onClick={() => selectDirectory(dir.path)}
                                  className="px-3 py-2 text-xs text-zinc-500 hover:text-white hover:bg-surface-active transition-colors border-l border-border"
                                >
                                  Select
                                </button>
                              </div>
                            ))
                          )}
                        </div>

                        {/* Select current directory button */}
                        <div className="px-3 py-2 border-t border-border">
                          <button
                            onClick={() => selectDirectory(dirBrowsePath)}
                            className="w-full px-3 py-1.5 rounded-md text-xs font-medium text-white bg-surface-active hover:bg-zinc-700 transition-colors"
                          >
                            Select current: {dirBrowsePath.split("/").pop() || dirBrowsePath}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Worktree options (blank tab) */}
                  {activeTab === "blank" && detectedRepos.length > 0 && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        <GitBranch className="w-3 h-3 text-zinc-500" />
                        <span className="text-xs text-zinc-500">Git Worktree</span>
                      </div>

                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={createWorktree}
                          onChange={(e) => setCreateWorktree(e.target.checked)}
                          className="w-4 h-4 rounded border-zinc-600 bg-canvas text-indigo-600 focus:ring-indigo-500 focus:ring-offset-0"
                        />
                        <span className="text-sm text-zinc-300">Create git worktree</span>
                      </label>

                      {createWorktree && (
                        <>
                          <div>
                            <label className="text-xs text-zinc-500 flex items-center gap-1 mb-1.5">
                              <GitBranch className="w-3 h-3" />
                              New branch name
                            </label>
                            <input
                              type="text"
                              value={branchName}
                              onChange={(e) => setBranchName(e.target.value)}
                              placeholder="e.g. feat/my-feature"
                              className="w-full px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm font-mono placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors"
                            />
                          </div>

                          <div className="space-y-2">
                            <label className="text-xs text-zinc-500 mb-1 block">Branch off from</label>
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="radio"
                                name="blank-worktree-base"
                                checked={multiRepoMode === 'main'}
                                onChange={() => setMultiRepoMode('main')}
                                className="w-3.5 h-3.5 text-indigo-600 bg-canvas border-zinc-600"
                              />
                              <span className="text-sm text-zinc-300">A specific base branch</span>
                            </label>
                            {multiRepoMode === 'main' && (
                              <input
                                type="text"
                                value={baseBranch}
                                onChange={(e) => setBaseBranch(e.target.value)}
                                placeholder="main"
                                className="w-full px-3 py-2 rounded-md bg-canvas border border-border text-white text-sm font-mono placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors ml-5"
                                style={{ width: 'calc(100% - 1.25rem)' }}
                              />
                            )}
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="radio"
                                name="blank-worktree-base"
                                checked={multiRepoMode === 'current'}
                                onChange={() => setMultiRepoMode('current')}
                                className="w-3.5 h-3.5 text-indigo-600 bg-canvas border-zinc-600"
                              />
                              <div>
                                <span className="text-sm text-zinc-300">Each repo's current branch</span>
                                {detectedRepos.length > 0 && (
                                  <p className="text-[10px] text-zinc-600">
                                    {detectedRepos.filter(r => selectedRepoPaths.has(r.path)).map(r => `${r.name}: ${r.branch}`).join(', ')}
                                  </p>
                                )}
                              </div>
                            </label>
                          </div>

                          {detectedRepos.length > 1 && (
                            <div className="rounded-md border border-zinc-600/30 bg-zinc-700/20 p-3 space-y-3">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  <p className="text-xs text-zinc-300 font-medium">
                                    Repos in {(cwd || launchCwd || "").split("/").pop() || cwd || launchCwd}
                                  </p>
                                  {scanningRepos && <Loader2 className="w-3 h-3 text-zinc-400 animate-spin" />}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const allSelected = detectedRepos.every(r => selectedRepoPaths.has(r.path));
                                    setSelectedRepoPaths(allSelected ? new Set() : new Set(detectedRepos.map(r => r.path)));
                                  }}
                                  className="text-[10px] text-zinc-400 hover:text-zinc-300 transition-colors"
                                >
                                  {detectedRepos.every(r => selectedRepoPaths.has(r.path)) ? "Deselect all" : "Select all"}
                                </button>
                              </div>

                              <div className="space-y-1.5">
                                {detectedRepos.map((repo) => (
                                  <label key={repo.path} className="flex items-center gap-2 cursor-pointer group">
                                    <input
                                      type="checkbox"
                                      checked={selectedRepoPaths.has(repo.path)}
                                      onChange={(e) => {
                                        const next = new Set(selectedRepoPaths);
                                        if (e.target.checked) next.add(repo.path);
                                        else next.delete(repo.path);
                                        setSelectedRepoPaths(next);
                                      }}
                                      className="w-3.5 h-3.5 rounded border-zinc-600 bg-canvas text-indigo-600 focus:ring-indigo-500 focus:ring-offset-0"
                                    />
                                    <span className="text-xs text-zinc-300 group-hover:text-white transition-colors font-mono">
                                      {repo.name}
                                    </span>
                                    <span className="text-[10px] text-zinc-600 font-mono">{repo.branch}</span>
                                    {repo.dirty && <span className="text-[10px] text-amber-500">modified</span>}
                                  </label>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="px-5 py-3 bg-canvas border-t border-border flex justify-end gap-2 flex-shrink-0">
                  <button
                    onClick={handleClose}
                    className="px-3 py-1.5 rounded-md text-sm text-zinc-400 hover:text-white hover:bg-surface-active transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleCreate}
                    disabled={!selectedAgent || (!selectedAgent?.command && !commandArgs) || (activeTab === "linear" && !selectedTicket) || (activeTab === "github" && !selectedGithubIssue)}
                    className="px-4 py-1.5 rounded-md text-sm font-medium text-canvas bg-white hover:bg-zinc-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {isReplacing
                      ? "Start Session"
                      : count > 1
                      ? `Create ${count} Agents`
                      : "Create"}
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>,
    document.body
  );
}
