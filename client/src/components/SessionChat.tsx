import { isWorkspaceCommand, runWorkspaceCommand } from "../utils/workspaceCommands";
import { AgentConnection, ChatControls } from "./chat/ChatControls";
import { CommandDialog } from "./chat/CommandDialog";
import { ChatContextPicker } from "./chat/ChatContextPicker";
import { useMultiplayerUI } from "./MultiplayerCanvas";
import { useChatAttachments } from "./chat/useChatAttachments";
import { ChatHistoryRail } from "./chat/ChatHistoryRail";
import { WorkTurn, conversationTurns } from "./chat/WorkTurn";
import { useChatTransport } from "./chat/useChatTransport";
import { ToolCallCard } from "./chat/ToolCallCard";
import { GoalProgress } from "./chat/GoalProgress";
import { isNativeMenuCommand, type ChatMessage, type ChatResponse } from "./chat/chatModel";
import { memo, type FormEvent, useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import { AgentIcon } from "./AgentIcon";
import { Codicon } from "./Codicon";
import { HighlightedMarkdown } from "./HighlightedMarkdown";
import { useStore } from "../stores/useStore";


interface SessionChatProps {
  sessionId: string;
  directory: string;
  statusLabel: string;
  statusColor: string;
  agentId: string;
  agentName: string;
  agentColor: string;
  showHeader?: boolean;
  autoFocus?: boolean;
  sharedAccount?: string;
  onShare?: () => void;
}

function isProbeResearchTool(message: ChatMessage): boolean {
  if (message.role !== "tool") return false;
  const name = `${message.toolName || ""} ${message.toolSummary || ""}`.toLowerCase();
  return /probe[-_ ]?research|probe_research/.test(name);
}

function probeResearchTarget(message: ChatMessage): { run?: string; metric?: string } {
  const content = [
    message.toolName,
    message.toolSummary,
    message.toolInput,
    message.toolOutput,
    message.text,
  ].filter(Boolean).join("\n");
  const run = content.match(/"(?:run_id|run_slug|run)"\s*:\s*"([^"]+)"/i)?.[1]
    || content.match(/\brun:([a-z0-9][a-z0-9._-]*)/i)?.[1];
  const metric = content.match(/"(?:metric_key|metric|key)"\s*:\s*"([^"]+)"/i)?.[1]
    || content.match(/\bmetric:([a-z0-9][a-z0-9._/-]*)/i)?.[1];
  return { run, metric };
}

export const SessionChat = memo(function SessionChat(props: SessionChatProps) {
  return <SessionConversation key={`${props.sharedAccount || "local"}:${props.sessionId}`} {...props} />;
});

function SessionConversation({
  sessionId,
  directory,
  statusLabel,
  statusColor,
  agentId,
  agentName,
  agentColor,
  showHeader = true,
  autoFocus = false,
  sharedAccount,
  onShare,
}: SessionChatProps) {
  const transport = useChatTransport(sessionId, sharedAccount);
  const images = useChatAttachments(sessionId, sharedAccount);
  const fileInput = useRef<HTMLInputElement>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [commandDialog, setCommandDialog] = useState<string | null>(null);
  const [dismissedAttention, setDismissedAttention] = useState("");
  const attentionKey = transport.control?.phase === "attention" && !["Sign in to continue", "The agent needs attention"].includes(transport.control.title) ? JSON.stringify([transport.control.title, transport.control.detail, transport.control.menu?.kind, transport.control.menu?.title]) : "";
  // Reading a question never sends input or changes permissions. Keep it in its own chat.
  useEffect(() => {
    if (!sharedAccount && attentionKey && attentionKey !== dismissedAttention && commandDialog === null) setCommandDialog("Command");
    if (!attentionKey) setDismissedAttention("");
  }, [attentionKey, dismissedAttention, commandDialog, sharedAccount]);
  const [dragging, setDragging] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ name: string; url: string } | null>(null);
  const { messages, pending: optimisticMessages, state: chatState, connected, working: transcriptWorking, startupPrompt, error: sendError } = transport;
  const draftKey = `openui-chat-draft:${sharedAccount ? `${sharedAccount}:` : ""}${sessionId}`;
  const [draft, setDraft] = useState(() => {
    try { return sessionStorage.getItem(draftKey) ?? localStorage.getItem(draftKey) ?? ""; } catch { return ""; }
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const followingRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const linkHistoryHydratedRef = useRef(false);

  const processedProbeMessagesRef = useRef<Set<string>>(new Set());
  const openBrowserUrl = useStore((state) => state.openBrowserUrl);

  useEffect(() => {
    for (const storage of [sessionStorage, localStorage]) {
      try { if (draft) storage.setItem(draftKey, draft); else storage.removeItem(draftKey); } catch { /* Storage is optional. */ }
    }
  }, [draftKey, draft]);

  useEffect(() => {
    if (chatState !== "ready" || linkHistoryHydratedRef.current) return;
    for (const message of messages) {

      if (message.role === "tool") processedProbeMessagesRef.current.add(message.id);
    }
    linkHistoryHydratedRef.current = true;
  }, [chatState, messages]);

  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  }, [draft]);

  const jumpToLatest = () => {
    followingRef.current = true;
    setShowJump(false);
    const scroll = scrollRef.current;
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
  };

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      if (followingRef.current) jumpToLatest();
    });
    observer.observe(content);
    if (scrollRef.current) observer.observe(scrollRef.current);
    return () => observer.disconnect();
  }, []);

  const visibleMessages = useMemo(
    () => [...messages, ...optimisticMessages].filter((message) => !(message.role === "system" && message.startup)),
    [messages, optimisticMessages],
  );
  const turns = useMemo(() => conversationTurns(visibleMessages), [visibleMessages]);
  const sessionUnavailable = ["offline", "disconnected", "error"].some((state) =>
    statusLabel.toLowerCase().includes(state),
  );
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const workspaceInFlight = useRef(false);
  const [workspaceError, setWorkspaceError] = useState("");
  const workspaceCommand = !sharedAccount && isWorkspaceCommand(draft);
  const canRunWorkspace = workspaceCommand && !workspaceBusy && images.images.length === 0;
  const selectedNodeId = useStore(state => state.selectedNodeId);
  const startup = [...messages].reverse().find(message => message.startup)?.startup;
  useEffect(() => {
    const store=useStore.getState();
    if(sharedAccount || !startup || store.sessions.get(selectedNodeId || "")?.sessionId !== sessionId || !["claude","codex"].includes(agentId)) return;
    store.rememberAgentSetup(agentId as "claude"|"codex", startup);
    store.rememberWorkingDirectory(directory);
    useStore.setState({lastChatAgent:agentId as "claude"|"codex"});
  },[selectedNodeId,sessionId,startup?.model,startup?.effort,startup?.permissionMode,startup?.sandboxMode]);
  const commandWithFiles = isNativeMenuCommand(draft.trim()) && images.images.length > 0;
  const canSend = !commandWithFiles && connected && chatState === "ready" && !(transport.control ? !transport.control.canSend : sessionUnavailable || Boolean(startupPrompt)) && !transport.sending && !images.blocked;
  // A new agent takes a few seconds to start. A message written in that time
  // waits in the composer and goes out the moment the agent can take it.
  const starting = !sharedAccount && !commandWithFiles && !transport.sending && !images.blocked
    && (transport.control ? transport.control.phase === "starting" : connected && chatState === "connecting" && !sessionUnavailable);
  // A chat started from Home arrives with its first message already written
  // and asked to be sent: it waits here like one written while the agent starts.
  const launchSendKey = `openui-chat-send:${sessionId}`;
  const launchSend = useRef(false);
  const [sendWhenReady, setSendWhenReady] = useState(() => {
    try { launchSend.current = !sharedAccount && Boolean(sessionStorage.getItem(launchSendKey)) && Boolean(draft.trim()); } catch { /* Storage is optional. */ }
    return launchSend.current;
  });
  useEffect(() => { try { sessionStorage.removeItem(launchSendKey); } catch { /* Storage is optional. */ } }, [launchSendKey]);
  useEffect(() => { if (!draft.trim() && !images.attachments.length) setSendWhenReady(false); }, [draft, images.attachments.length]);
  useEffect(() => {
    if (!sendWhenReady) return;
    if (canSend) { launchSend.current = false; setSendWhenReady(false); textareaRef.current?.form?.requestSubmit(); }
    // An agent that stops for a login or a question no longer takes the message unasked.
    // A chat that just opened has not heard from its agent yet: keep waiting for that.
    else if (!starting && !(launchSend.current && !(transport.control && connected && chatState === "ready"))) { launchSend.current = false; setSendWhenReady(false); }
  }, [sendWhenReady, canSend, starting, transport.control, connected, chatState]);
  const hasRunningTool = visibleMessages.some(
    (message) => message.role === "tool" && message.toolStatus === "running",
  );
  const lastConversationMessage = [...visibleMessages]
    .reverse()
    .find((message) => message.role !== "system");
  const waitingForAssistant =
    lastConversationMessage?.role === "user" || lastConversationMessage?.role === "tool";
  const statusSaysWorking = statusLabel.toLowerCase() === "working";
  // Claude's status hook can stay on "working" for a moment after the final
  // answer lands. A finished assistant message is stronger evidence: once it
  // exists, hide the spinner unless the transcript itself says work continues.
  const isAgentThinking = connected && (
    transcriptWorking === true ||
    (transcriptWorking === null && hasRunningTool && statusSaysWorking) ||
    (transcriptWorking === null && statusSaysWorking && waitingForAssistant)
  );

  useEffect(() => {
    if (sharedAccount || !linkHistoryHydratedRef.current || chatState !== "ready") return;

    const newProbeMessages = messages.filter(
      (message) =>
        isProbeResearchTool(message) &&
        message.toolStatus === "complete" &&
        !processedProbeMessagesRef.current.has(message.id),
    );
    if (newProbeMessages.length === 0) return;

    for (const message of newProbeMessages) {
      processedProbeMessagesRef.current.add(message.id);
    }

    const latest = newProbeMessages[newProbeMessages.length - 1];
    window.dispatchEvent(new CustomEvent("openui:probe-research", {
      detail: probeResearchTarget(latest),
    }));
  }, [chatState, messages]);

  const openChatLink = useCallback(
    (url: string) => sharedAccount ? window.open(url, "_blank", "noopener,noreferrer") : openBrowserUrl(url, "chat-click"),
    [openBrowserUrl, sharedAccount],
  );

  const send = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim() || (images.attachments.length ? "Please use the attached files as context." : "");
    if (!text || text.length > 12_000) return;
    if(workspaceCommand) {
      if(!canRunWorkspace || workspaceInFlight.current) return;
      workspaceInFlight.current=true;setWorkspaceBusy(true);setWorkspaceError("");
      void runWorkspaceCommand(text,directory).then(()=>setDraft(current=>current.trim()===text?"":current)).catch(e=>setWorkspaceError(e.message)).finally(()=>{workspaceInFlight.current=false;setWorkspaceBusy(false);});
      return;
    }
    if(!canSend) { if (starting) setSendWhenReady(true); return; }
    if (!sharedAccount && isNativeMenuCommand(text)) {
      // Keep the draft until the CLI accepts the command. A rejected command
      // must be recoverable even though it has no optimistic chat bubble.
      transport.send(text, [], () => {
        setDraft(current => current.trim() === text ? "" : current);
        setCommandDialog(text);
      });
      return;
    }
    if (transport.send(text, images.attachments)) { images.clear(); setDraft(""); jumpToLatest(); textareaRef.current?.focus(); }
  };

  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus();
  }, [autoFocus]);

  const answerStartupPrompt = transport.answerStartup;
  // A stopped agent cannot take a message. Its card replaces the composer; the draft waits behind it.
  const offline = !sharedAccount && Boolean(transport.control?.canResume);
  // The bar above the composer already says what the agent is waiting for.
  const noticeShown = !sharedAccount && Boolean(transport.control) && !["ready", "working"].includes(transport.control!.phase);
  const connectionLabel = transport.control && connected && !["unavailable", "unsupported"].includes(chatState) ? "" : transport.accessEnded ? "Access ended"
    : sessionUnavailable ? "Session offline · history is still available"
    : !connected ? "Reconnecting… Your draft is saved."
    : chatState === "unsupported" ? "Chat is not supported for this agent. Use Terminal."
    : chatState === "unavailable" ? "Could not refresh messages. Retrying…"
    : chatState === "connecting" ? "Connecting to the conversation…"
    : "";

  return (
    <section className="focus-chat-surface chat-conversation relative flex h-full min-h-0 flex-col overflow-hidden" data-agent={/claude/i.test(agentId) ? "claude" : /codex/i.test(agentId) ? "codex" : "other"} data-empty={visibleMessages.length === 0 && !isAgentThinking}>
      <div className="chat-history-region">
      <div ref={scrollRef} className="chat-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-10 pt-8 sm:px-8" onScroll={() => {
        const scroll = scrollRef.current;
        if (!scroll) return;
        followingRef.current = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 72;
        setShowJump(!followingRef.current);
      }}>
        <article ref={contentRef} className="mx-auto w-full max-w-[760px]" aria-label={`${agentName} conversation`}>
          {showHeader && (
            <header className="mb-8 flex items-center gap-3 border-b border-white/[0.055] pb-5">
              <span className="flex h-9 w-9 items-center justify-center rounded-[8px] border border-white/[0.07] bg-white/[0.035]">
                <AgentIcon
                  agentId={agentId}
                  iconId={agentId}
                  className="h-[22px] w-[22px]"
                  style={{ color: agentColor }}
                />
              </span>
              <span className="min-w-0">
                <strong className="pane-heading block truncate text-[14px] tracking-[-0.01em] text-zinc-100">
                  {agentName}
                </strong>
                <span
                  className="mt-0.5 flex items-center gap-1.5 text-[10.5px]"
                  style={{ color: connected ? statusColor : "oklch(57% 0.01 255)" }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: connected ? statusColor : "oklch(57% 0.01 255)" }}
                  />
                  {transport.control?.title || (connected ? statusLabel : "Connecting")}
                </span>
              </span>
            </header>
          )}

          {visibleMessages.length > 0 || isAgentThinking || startupPrompt ? (
            <div className="chat-message-list" role="log" aria-label="Conversation" aria-live="polite" aria-relevant="additions">
              {startupPrompt && !transport.control && (
                <StartupPromptCard
                  prompt={startupPrompt}
                  onConfirm={() => answerStartupPrompt("\r")}
                  onCancel={() => answerStartupPrompt("\x1b")}
                />
              )}
              {turns.map((turn, index) => <WorkTurn key={turn.id} turn={turn} active={isAgentThinking && index === turns.length - 1}
                showDate={index === 0}
                onOpenLink={openChatLink} onInspect={() => { followingRef.current = false; }}
                renderMessage={message => <ConversationMessage key={message.id} message={message}
                  onOpenLink={openChatLink} onPreviewImage={setPreviewImage}
                  onInspect={() => { followingRef.current = false; }}
                  onEdit={() => { setDraft(message.text || ""); images.restore(message.attachments || []); transport.dismissPending(message.id); textareaRef.current?.focus(); }} />} />)}
              {isAgentThinking && !turns.length && <WorkTurn turn={{ id: "pending", messages: [] }} active onOpenLink={openChatLink} onInspect={() => { followingRef.current = false; }} renderMessage={() => null} />}

            </div>
          ) : (
            !offline && <EmptyConversation agentId={agentId} agentColor={agentColor} state={chatState} control={noticeShown ? undefined : transport.control} />
          )}

        </article>
      </div>
      <ChatHistoryRail turns={turns} scrollRef={scrollRef} contentRef={contentRef} onNavigate={() => { followingRef.current = false; setShowJump(true); }} />
      </div>

      <div className="chat-composer-region">
      {transport.goal && !transport.accessEnded && <GoalProgress goal={transport.goal} fresh={connected && chatState === "ready" && transport.goalState === "live"} working={transcriptWorking === true} />}
      {showJump && <button type="button" className="chat-jump" onClick={jumpToLatest}><Codicon name="arrow-down" size={14} />Jump to latest</button>}
      {!sharedAccount && commandDialog === null && <AgentConnection sessionId={sessionId} agentId={agentId} control={transport.control} onRefresh={transport.retry} onContinue={() => { if (transport.control?.title === "Sign in to continue" && transport.control.canSend) transport.send("/login", [], () => setCommandDialog("/login")); else setCommandDialog("Command"); }} />}
      {commandDialog !== null && <CommandDialog sessionId={sessionId} command={commandDialog} agentName={agentName} color={agentColor} cwd={directory} onClose={() => { setDismissedAttention(attentionKey); setCommandDialog(null); transport.retry(); }} />}
      <form hidden={commandDialog !== null || offline} onSubmit={send} className="chat-composer-wrap"
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
        onDrop={(event) => { event.preventDefault(); setDragging(false); images.add(Array.from(event.dataTransfer.files)); }}>
        <input ref={fileInput} type="file" accept={sharedAccount ? "image/png,image/jpeg,image/gif,image/webp" : undefined} multiple hidden aria-label={sharedAccount ? "Choose images" : "Choose files"} onChange={(event) => { images.add(Array.from(event.target.files || [])); event.target.value = ""; }} />
        {connectionLabel && <div className="chat-connection" role="status" title={sharedAccount ? "New replies appear here automatically. This status covers the chat, not files on another computer." : undefined}>{connectionLabel}{chatState === "unavailable" && !transport.accessEnded && <button type="button" onClick={transport.retry}>Retry now</button>}</div>}
        <div className={`chat-composer ${dragging ? "chat-composer-dragging" : ""}`}>
          {dragging && <div className="chat-drop-hint">Drop {sharedAccount ? "images" : "files"} here</div>}
          {images.images.length > 0 && <div className="chat-image-tray" aria-label={sharedAccount ? "Attached images" : "Attached files"}>{images.images.map((image) => <div key={image.id} className={`chat-image-draft ${image.kind === "file" ? "chat-file-draft" : ""}`}>
            {image.kind === "file" ? <Codicon name="file-text" size={19} /> : <button type="button" className="chat-image-preview-button" aria-label={`Preview ${image.name}`} onClick={() => setPreviewImage(image)}><img src={image.url} alt={image.name} /></button>}
            <button type="button" className="chat-image-remove" aria-label={`Remove ${image.name}`} onClick={() => images.remove(image.id)}><Codicon name="close" size={12} /></button>
            <span title={image.name}>{image.status === "uploading" ? "Uploading…" : image.status === "failed" ? "Upload failed" : image.name}</span>
            {image.error && <small role="alert">{image.error}</small>}
          </div>)}</div>}
          <textarea ref={textareaRef} aria-label={`Message ${agentName}`} value={draft} onPaste={(event) => { const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/")); if (files.length) { event.preventDefault(); images.add(files); } }} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
            if (event.defaultPrevented) return;
            if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault(); event.stopPropagation(); event.currentTarget.form?.requestSubmit();
            }
          }} rows={1} placeholder={`Work with ${agentName}`} />
          {!sharedAccount ? <ChatControls sessionId={sessionId} agentId={agentId} control={transport.control} messages={messages} draft={draft} thinking={isAgentThinking} workspaceCommand={workspaceCommand}
            textarea={textareaRef} nativeControlsHidden={commandDialog !== null}
            onCommand={command => { setDraft(command); textareaRef.current?.focus(); }}
            onNativeCommand={command => { if (canSend) transport.send(command, [], () => setCommandDialog(command)); }}
            onContext={() => setContextOpen(true)} onRefresh={transport.retry} canUseCommands={canSend}
            sendDisabled={(!draft.trim() && !images.attachments.length) || draft.trim().length > 12_000 || !(workspaceCommand ? canRunWorkspace : canSend || starting)} sending={transport.sending || workspaceBusy || sendWhenReady}
            onShare={onShare || (() => useMultiplayerUI.getState().share({ id: sessionId, name: String(useStore.getState().nodes.find(node => node.data.sessionId === sessionId)?.data.customName || agentName), local: true }))}>
            <button type="button" className="chat-attach" aria-label={sharedAccount ? "Attach images" : "Attach files"} title="Add images, text, code, or PDFs" onClick={() => fileInput.current?.click()} disabled={images.images.length >= 8}><Codicon name="add" size={21} /></button>
          </ChatControls> : <div className="chat-composer-footer">
            <button type="button" className="chat-attach" aria-label={sharedAccount ? "Attach images" : "Attach files"} title="Add images, text, code, or PDFs" onClick={() => fileInput.current?.click()} disabled={images.images.length >= 8}><Codicon name="add" size={21} /></button>
            <span className="chat-directory" title={directory}><Codicon name="folder" size={13} /><span>{directory.split(/[\\/]/).filter(Boolean).pop() || directory}</span></span>
            {onShare && <button type="button" className="chat-attach" aria-label="Share session" onClick={onShare}><Codicon name="link-external" size={17} /></button>}
            <button type="submit" className="chat-send" disabled={(!draft.trim() && !images.attachments.length) || draft.trim().length > 12_000 || !canSend} aria-label="Send message"><Codicon name={transport.sending ? "loading" : "arrow-up"} size={18} /></button>
          </div>}

        </div>
        {sendWhenReady && <p className="chat-send-queued" role="status">Starting the agent. Your message sends as soon as it is ready. <button type="button" onClick={() => setSendWhenReady(false)}>Don’t send</button></p>}
        {workspaceError && <p className="chat-send-error" role="alert">{workspaceError}</p>}
        {commandWithFiles && <p className="chat-send-error" role="alert">Remove attachments before running a command. Your files will stay in this draft until you remove them.</p>}
        {images.error && <p className="chat-send-error" role="alert">{images.error}</p>}
        {(sendError || draft.trim().length > 12_000) && <p className="chat-send-error" role="alert">{draft.trim().length > 12_000 ? "Message is too long. Please use 12,000 characters or fewer." : sendError}</p>}
      </form>
      </div>
      {contextOpen && <ChatContextPicker sessionId={sessionId} onAttach={file => images.add([file])} onClose={() => setContextOpen(false)} />}
      {previewImage && <ImagePreview image={previewImage} onClose={() => setPreviewImage(null)} />}
    </section>
  );
}

function StartupPromptCard({
  prompt,
  onConfirm,
  onCancel,
}: {
  prompt: NonNullable<ChatResponse["startupPrompt"]>;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <section className="rounded-[10px] border border-[#D97757]/25 bg-[#D97757]/[0.055] p-4" aria-label={prompt.title}>
      <div className="flex items-start gap-3">
        <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[7px] bg-[#D97757]/10 text-[#D97757]">
          <Codicon name="warning" size={14} />
        </span>
        <div className="min-w-0 flex-1">
          <strong className="block text-[13px] font-medium text-zinc-200">{prompt.title}</strong>
          <p className="mt-1 text-[11.5px] leading-5 text-zinc-500">{prompt.detail}</p>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={onConfirm}
              className="rounded-[7px] bg-zinc-100 px-3 py-1.5 text-[11px] font-medium text-zinc-900 hover:bg-white"
            >
              {prompt.confirmLabel}
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="workspace-icon-button rounded-[7px] px-3 py-1.5 text-[11px] text-zinc-400 hover:text-zinc-200"
            >
              {prompt.cancelLabel}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function ConversationMessage({
  message,
  onOpenLink,
  onPreviewImage,
  onEdit,
  onInspect,
}: {
  message: ChatMessage;
  onOpenLink: (url: string) => void;
  onPreviewImage: (image: { name: string; url: string }) => void;
  onEdit: () => void;
  onInspect: () => void;
}) {
  if (message.role === "user") {
    return (
      <div className="chat-user-row flex justify-end">
        <div className="chat-user-bubble">
          {!!message.attachments?.length && <div className="chat-sent-images">{message.attachments.map((image) => image.kind === "file" ? <span className="pane-file-chip" key={image.id}><Codicon name="file-text" size={14} />{image.name}</span> : <button key={image.id} type="button" aria-label={`Preview ${image.name}`} onClick={() => onPreviewImage(image)}><img src={image.url} alt={image.name} /></button>)}</div>}
          <p className="m-0 whitespace-pre-wrap break-words">{message.text}</p>
          {(message.delivery === "failed" || message.delivery === "uncertain") && <span className="chat-delivery">{message.delivery === "failed" ? "Not sent" : "Send not confirmed"}{message.delivery === "failed" && <button type="button" onClick={onEdit}>Edit and retry</button>}</span>}
        </div>
      </div>
    );
  }

  if (message.role === "tool") {
    return <ToolCallCard message={message} onOpenLink={onOpenLink} onInspect={onInspect} />;
  }

  return (
    <div className="chat-assistant-message">
      <MessageMarkdown text={message.text || ""} onOpenLink={onOpenLink} />
      {message.text && <CopyAnswer text={message.text} />}
    </div>
  );
}

function ImagePreview({ image, onClose }: { image: { name: string; url: string }; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="chat-image-dialog" aria-label={`Image preview: ${image.name}`} onClose={onClose} onKeyDown={(event) => event.stopPropagation()} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <header><span>{image.name}</span><button type="button" aria-label="Close image preview" onClick={onClose} autoFocus><Codicon name="close" size={18} /></button></header>
      <img src={image.url} alt={image.name} />
    </dialog>
  );
}

function CopyAnswer({ text }: { text: string }) {
  const [status, setStatus] = useState("");
  return <button type="button" className="chat-answer-copy" aria-label={status || "Copy answer"} title={status || "Copy answer"} onClick={async () => {
    try { await navigator.clipboard.writeText(text); setStatus("Copied"); }
    catch { setStatus("Could not copy"); }
  }}><Codicon name={status === "Copied" ? "check" : "copy"} size={13} />{status && <span role="status">{status}</span>}</button>;
}

function MessageMarkdown({ text, onOpenLink }: { text: string; onOpenLink: (url: string) => void }) {
  return (
    <HighlightedMarkdown
      text={text}
      onOpenLink={onOpenLink}
      className="chat-message-markdown min-w-0"
    />
  );
}

function EmptyConversation({
  agentId,
  agentColor,
  state,
  control,
}: {
  agentId: string;
  agentColor: string;
  state: ChatResponse["state"];
  control?: ChatResponse["control"];
}) {
  const copy = control && control.phase !== "ready" ? control.detail : state === "ready" ? ""
    : state === "unsupported" ? "This agent uses Terminal. Chat is not available."
    : state === "unavailable" ? "Messages could not load. Retrying…"
    : "Connecting to your conversation…";

  return (
    <div className="chat-empty">
      <div className="text-center">
        <span className="chat-empty-agent">
          <AgentIcon agentId={agentId} iconId={agentId} className="h-[22px] w-[22px]" style={{ color: agentColor }} />
        </span>
        <h2 className="pane-chat-heading">What would you like to build?</h2>
        {copy && <p className="mt-3 text-[13px] text-zinc-500">{copy}</p>}
      </div>
    </div>
  );
}
