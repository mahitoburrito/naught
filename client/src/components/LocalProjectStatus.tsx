import { useEffect, useState } from "react";
import { fileSyncLabels } from "../lib/fileSyncStatus";
type Project = { sessionId: string; accountId: string; name: string; syncState: string };

/** One quiet line for the project this computer is actually running. */
export function LocalProjectStatus({ sessionId, accountId }: { sessionId: string; accountId: string }) {
  const [project, setProject] = useState<Project | null>(null);
  useEffect(() => {
    const api = window.electronAPI; if (!api?.isElectron) return;
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await api.invoke("runner:project", { sessionId, accountId });
        if (!disposed) setProject(value?.sessionId === sessionId && value.accountId === accountId ? value : null);
      } catch { if (!disposed) setProject(null); }
      if (!disposed) timer = setTimeout(poll, 1500);
    };
    void poll(); return () => { disposed = true; clearTimeout(timer); };
  }, [sessionId, accountId]);
  if (!project || project.sessionId !== sessionId || project.accountId !== accountId) return null;
  const label = project.syncState === "local" ? "Local folder" : fileSyncLabels[project.syncState] || "Checking file sync…";
  return <div className="mp-local-project" role="status" title={`${project.name} · ${label}`}><span>{project.name}</span><span>{label}</span></div>;
}
