import { createPortal } from "react-dom";
import { undoDeletedSessions } from "../utils/deleteSessions";
import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Undo2, X } from "./icons";
import { useStore } from "../stores/useStore";

export function UndoDeleteToast() {
  const { deleteToast, setDeleteToast } = useStore();
  const [progress, setProgress] = useState(100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toastItems = deleteToast?.items?.length
    ? deleteToast.items
    : deleteToast
      ? [{ sessionId: deleteToast.sessionId, nodeId: deleteToast.nodeId, sessionName: deleteToast.sessionName }]
      : [];

  useEffect(() => {
    if (!deleteToast) {
      setProgress(100);
      return;
    }

    const duration = 10_000;
    const expiresAt = deleteToast.expiresAt || Date.now() + 5000;
    setError("");

    const interval = setInterval(() => {
      const remaining = Math.max(0, (expiresAt - Date.now()) / duration * 100);
      setProgress(remaining);
      if (remaining <= 0) {
        clearInterval(interval);
      }
    }, 50);

    return () => clearInterval(interval);
  }, [deleteToast]);

  const handleUndo = async () => {
    if (!deleteToast || busy) return;
    clearTimeout(deleteToast.timeout);
    setBusy(true); setError("");
    const failed = await undoDeletedSessions(toastItems);
    setBusy(false);
    if (!failed.length) setDeleteToast(null);
    else {
      setError(`${failed.length} could not be restored. The undo time may have ended.`);
    }
  };

  const handleDismiss = () => {
    if (deleteToast) {
      clearTimeout(deleteToast.timeout);
    }
    setDeleteToast(null);
  };

  return createPortal(
    <AnimatePresence>
      {deleteToast && (
        <motion.div
          initial={{ y: 80, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 80, opacity: 0 }}
          transition={{ type: "spring", stiffness: 400, damping: 30 }}
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[100] flex items-center gap-3 px-4 py-3 rounded-lg bg-zinc-800 border border-zinc-700 shadow-2xl"
        >
          {/* Progress bar */}
          <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-zinc-700 rounded-b-lg overflow-hidden">
            <div
              className="h-full transition-all duration-100 ease-linear"
              style={{ width: `${progress}%`, backgroundColor: "#D97652" }}
            />
          </div>

          <span className="text-sm text-zinc-300">
            Deleted{" "}
            <span className="font-medium text-white">
              {toastItems.length > 1 ? `${toastItems.length} sessions` : `"${deleteToast.sessionName}"`}
            </span>
          </span>

          <button
            disabled={busy}
            onClick={handleUndo}
            className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-white text-zinc-900 text-sm font-medium hover:bg-zinc-100 transition-colors"
          >
            <Undo2 className="w-3.5 h-3.5" />
            {busy ? "Restoring…" : "Undo"}
          </button>

          {error && <span role="alert" className="text-xs text-red-400">{error}</span>}
          <button
            aria-label="Dismiss undo"
            disabled={busy}
            onClick={handleDismiss}
            className="p-1 text-zinc-500 hover:text-white transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  , document.querySelector("dialog[open]") || document.body);
}
