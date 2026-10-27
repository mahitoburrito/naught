import { EditorState } from "@codemirror/state";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { useEffect, useRef, useState } from "react";
import { basicSetup } from "codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { useStore } from "../stores/useStore";
import { Codicon } from "./Codicon";
import "./CodeEditorPanel.css";

type FileData = {root:string;path:string;content:string;revision:string};
type Entry = {name:string;path:string;directory:boolean};
async function request<T>(url:string, init?:RequestInit):Promise<T> {
  const response = await fetch(url,init); const data = await response.json();
  if(!response.ok) throw new Error(data.error || "Could not open the file.");
  return data;
}
function CodeText({file,onChange,onSave}:{file:FileData;onChange:(text:string)=>void;onSave:()=>void}) {
  const parent = useRef<HTMLDivElement>(null);
  const callbacks = useRef({onChange,onSave}); callbacks.current={onChange,onSave};
  useEffect(()=>{
    if(!parent.current) return;
    const ext = file.path.split(".").pop();
    const language = /^(js|jsx|ts|tsx)$/.test(ext||"") ? javascript({typescript:ext?.startsWith("ts"),jsx:ext?.endsWith("x")}) : ext === "py" ? python() : ext === "json" ? json() : ext === "md" ? markdown() : [];
    const view = new EditorView({parent:parent.current, doc:file.content, extensions:[basicSetup,language,EditorState.lineSeparator.of(file.content.includes("\r\n")?"\r\n":"\n"),
      syntaxHighlighting(HighlightStyle.define([
        {tag:tags.keyword,color:"var(--editor-keyword)"},{tag:[tags.string,tags.regexp],color:"var(--editor-string)"},
        {tag:[tags.number,tags.bool,tags.null],color:"var(--editor-number)"},{tag:tags.comment,color:"var(--ink-muted)",fontStyle:"italic"},
        {tag:[tags.function(tags.variableName),tags.typeName],color:"var(--editor-name)"}
      ])),
      keymap.of([{key:"Mod-s",run:()=>{callbacks.current.onSave();return true;}}]),
      EditorView.updateListener.of(update=>{if(update.docChanged) callbacks.current.onChange(update.state.doc.toString());}),
      EditorView.contentAttributes.of({"aria-label":`Edit ${file.path}`}),
      EditorView.theme({"&":{height:"100%",backgroundColor:"transparent",color:"var(--ink)"},".cm-scroller":{overflow:"auto",fontFamily:"ui-monospace, SFMono-Regular, Menlo, monospace",fontSize:"12px",lineHeight:"1.65"},".cm-gutters":{backgroundColor:"var(--focus-charcoal-raised)",color:"var(--ink-muted)",border:"none"},".cm-activeLine, .cm-activeLineGutter":{backgroundColor:"color-mix(in srgb, var(--ink) 5%, transparent)"},".cm-cursor":{borderLeftColor:"var(--ink)"},".cm-selectionBackground":{backgroundColor:"#748eaa44 !important"}})
    ]});
    return ()=>view.destroy();
  },[file.root,file.path]);
  return <div className="code-editor-document" ref={parent}/>;
}
export function CodeEditorPanel() {
  const {editorRoot,editorOpen,setEditorOpen,browserPanelWidth} = useStore();
  const [root,setRoot] = useState("");
  const [folder,setFolder] = useState("");
  const [entries,setEntries] = useState<Entry[]>([]);
  const [file,setFile] = useState<FileData|null>(null);
  const [text,setText] = useState("");
  const [saved,setSaved] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [pending,setPending] = useState<null|(()=>void)>(null);
  const [generation,setGeneration] = useState(0);
  const dirty = !!file && text !== saved;
  const saving = useRef(false);
  useEffect(()=>{
    if(!file) return;
    const key=`pane-editor-draft:${file.root}/${file.path}`;
    try {if(dirty)localStorage.setItem(key,JSON.stringify({content:text,revision:file.revision,base:saved}));else localStorage.removeItem(key);}catch{/* Saving to disk remains available. */}
  },[file?.root,file?.path,file?.revision,text,saved,dirty]);
  useEffect(()=>{
    const warn=(event:BeforeUnloadEvent)=>{if(dirty){event.preventDefault();event.returnValue="";}};
    window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn);
  },[dirty]);
  const latest = useRef({file,text}); latest.current={file,text};
  useEffect(()=>{
    if(!editorRoot || editorRoot===root) return;
    const change=()=>{setRoot(editorRoot);setFolder("");setFile(null);setError("");};
    if(dirty) setPending(()=>change); else change();
  },[editorRoot]);
  useEffect(()=>{
    if(!root) return;
    const abort = new AbortController();
    request<{entries:Entry[]}>(`/api/workspace-files/list?root=${encodeURIComponent(root)}&path=${encodeURIComponent(folder)}`,{signal:abort.signal}).then(data=>setEntries(data.entries)).catch(e=>{if(e.name!=="AbortError")setError(e.message);});
    return ()=>abort.abort();
  },[root,folder]);
  const guard=(action:()=>void)=>{if(dirty)setPending(()=>action);else action();};
  const openFile=async(path:string)=>{
    setBusy(true);setError("");
    try {
      const data=await request<FileData>(`/api/workspace-files/read?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`);
      let draft:{content:string;revision:string;base:string}|null=null;
      try {const value=JSON.parse(localStorage.getItem(`pane-editor-draft:${data.root}/${data.path}`)||"null");if(value&&typeof value.content==="string"&&typeof value.revision==="string"&&typeof value.base==="string")draft=value;}catch{}
      setFile(draft?{...data,content:draft.content,revision:draft.revision}:data);setText(draft?.content??data.content);setSaved(draft?.base??data.content);setGeneration(n=>n+1);
      if(draft&&draft.revision!==data.revision)setError("Your edit was restored, but the file changed on disk. Copy your changes before reloading.");
    }
    catch(e){setError((e as Error).message);}finally{setBusy(false);}
  };
  const save=async(after?:()=>void)=>{
    if(saving.current) return;
    const snapshot=latest.current;if(!snapshot.file) return;
    saving.current=true;setBusy(true);setError("");
    try {const data=await request<FileData>("/api/workspace-files/save",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...snapshot.file,content:snapshot.text})});setFile(current=>current ? {...current,revision:data.revision}:current);setSaved(snapshot.text);if(latest.current.text===snapshot.text){setPending(null);after?.();}}
    catch(e){setError((e as Error).message);}finally{saving.current=false;setBusy(false);}
  };
  return <aside className="code-editor-panel" style={{width:browserPanelWidth,display:editorOpen?undefined:"none"}} aria-label="Code editor">
    <header><Codicon name="code" size={15}/><strong>Editor</strong><span title={root}>{root.split("/").pop()}</span><button aria-label="Close editor" onClick={()=>setEditorOpen(false)}><Codicon name="close" size={16}/></button></header>
    {pending && <div className="editor-notice">Save your changes first?<div><button disabled={busy} onClick={()=>void save(pending)}>Save</button><button disabled={busy} onClick={()=>{if(file){try{localStorage.removeItem(`pane-editor-draft:${file.root}/${file.path}`);}catch{}}setPending(null);pending();}}>Discard</button><button onClick={()=>{setPending(null);useStore.setState({editorRoot:root});}}>Keep editing</button></div></div>}
    {error && <div className="editor-notice" role="alert">{error}</div>}
    <div className="code-editor-body">
      <nav aria-label="Project files"><div className="editor-folder"><button disabled={!folder} aria-label="Parent folder" onClick={()=>setFolder(folder.split("/").slice(0,-1).join("/"))}><Codicon name="arrow-up" size={13}/></button><span title={root+"/"+folder}>{folder.split("/").pop()||root.split("/").pop()}</span></div>
        {entries.map(entry=><button key={entry.path} disabled={busy} className={entry.path===file?.path?"selected":""} title={entry.path} onClick={()=>entry.directory?setFolder(entry.path):guard(()=>void openFile(entry.path))}><Codicon name={entry.directory?"folder":"file-code"} size={13}/><span>{entry.name}</span></button>)}
      </nav>
      <section><div className="editor-filebar"><span title={file?.path}>{file?.path.split("/").pop()||"Choose a file"}{dirty?" •":""}</span>{file&&<><button disabled={busy} onClick={()=>guard(()=>void openFile(file.path))}>Reload</button><button disabled={busy||!dirty} onClick={()=>void save()}>Save</button></>}</div>
      {file?<CodeText key={`${file.root}/${file.path}/${generation}`} file={file} onChange={setText} onSave={()=>void save()}/>:<p className="editor-empty">Open a file to edit it here.<br/>⌘S / Ctrl+S saves.</p>}</section>
    </div>
  </aside>;
}
