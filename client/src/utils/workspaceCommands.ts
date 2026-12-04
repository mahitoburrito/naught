import { useStore } from "../stores/useStore";
import { agentWorkingDirectory, lastAgentId, launchAgentChat } from "./agentLauncher";
import { normalizeUrl } from "../components/BrowserView";
export const workspaceCommands = [
  ["New Claude chat · same folder & saved setup", "/claude"],
  ["New Codex chat · same folder & saved setup", "/codex"],
  ["New Gemini chat · same folder", "/gemini"],
  ["Add a chat to Focus", "/focus"],
  ["New chat · last agent & setup", "/agent"],
  ["Open project files beside chat", "/editor"],
  ["Open Pane browser · optional URL", "/browser"],
  ["View research runs", "/research"],
  ["Canvas beside your chats", "/canvas"],
  ["Timeline · what every agent did", "/timeline"],
];
export function isWorkspaceCommand(text:string) {return /^\/(claude|codex|gemini|agent|focus|editor|browser|research|canvas|timeline)(?:\s|$)/i.test(text.trim());}
export async function runWorkspaceCommand(text:string, cwd=agentWorkingDirectory()):Promise<void> {
  const match=/^\/(claude|codex|gemini|agent|focus|editor|browser|research|canvas|timeline)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if(!match) throw new Error("Choose a Pane command.");
  const name=match[1].toLowerCase(), argument=match[2]?.trim()||"", store=useStore.getState();
  if(["claude","codex","gemini","agent"].includes(name)) {
    const agent=name==="agent"?lastAgentId():name as "claude"|"codex"|"gemini";
    const node=await launchAgentChat(agent,{cwd,draft:argument});
    if(!node) throw new Error(useStore.getState().agentLaunchError||"This agent is already starting.");
  } else if(name==="browser") {
    const url=argument?normalizeUrl(argument):store.browserUrl;
    if(argument&&!url) throw new Error("Use a web address, like https://example.com.");
    if(url) store.openBrowserUrl(url); else store.setBrowserPanelOpen(true);
  } else {
    if(argument) throw new Error(`Use /${name} without extra text.`);
    if(name==="focus") store.setFocusPickerOpen(true);
    if(name==="editor") {if(!cwd) throw new Error("Choose a project folder first.");store.openEditor(cwd);}
    if(name==="research") {store.setEditorOpen(false);store.setSidebarOpen(false);store.setViewMode("research");}
    if(name==="canvas"||name==="timeline") {if(store.viewMode!=="focus") store.setViewMode("focus");store.openSidePanel(name);}
  }
}
