import { useEffect, useRef, useState } from "react";
import type { ChatAttachment } from "./chatModel";

export interface DraftImage { id: string; name: string; url: string; status: "uploading" | "ready" | "failed"; kind?: "image" | "file"; attachment?: ChatAttachment; error?: string }
const TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export function useChatAttachments(sessionId: string, sharedAccount?: string) {
  const prefix = sharedAccount ? "/api/multiplayer/sessions" : "/api/sessions";
  const key = `openui-chat-images:${sharedAccount ? `${sharedAccount}:` : ""}${sessionId}`;
  const [images, setImages] = useState<DraftImage[]>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "[]");
      return Array.isArray(saved) ? saved.filter((item) => item?.attachment?.id && item.status === "ready").slice(0, 8) : [];
    } catch { return []; }
  });
  const imagesRef = useRef(images);
  const requests = useRef(new Map<string, AbortController>());
  const objectUrls = useRef(new Set<string>());
  const mounted = useRef(true);
  const [error, setError] = useState("");
  const update = (fn: (items: DraftImage[]) => DraftImage[]) => {
    imagesRef.current = fn(imagesRef.current);
    setImages(imagesRef.current);
  };
  useEffect(() => {
    try { sessionStorage.setItem(key, JSON.stringify(images.filter((item) => item.status === "ready"))); } catch { /* Drafts still work without storage. */ }
  }, [images, key]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requests.current.forEach((controller) => controller.abort());
      objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);
  const add = (files: File[]) => {
    setError("");
    for (const file of files) {
      const isImage = TYPES.has(file.type);
      if (sharedAccount && !isImage) { setError("Choose PNG, JPG, GIF, or WebP images."); continue; }
      if (!file.size || file.size > 20 * 1024 * 1024) { setError("Each file must be under 20 MB."); continue; }
      if (imagesRef.current.length >= 8) { setError("You can attach up to 8 files."); break; }
      const id = crypto.randomUUID();
      const url = URL.createObjectURL(file);
      objectUrls.current.add(url);
      const controller = new AbortController();
      requests.current.set(id, controller);
      update((items) => [...items, { id, name: file.name || "Image", url, kind: isImage ? "image" : "file", status: "uploading" }]);
      const form = new FormData(); form.append(isImage ? "image" : "file", file);
      const timer = setTimeout(() => controller.abort(), 30_000);
      void fetch(`${prefix}/${encodeURIComponent(sessionId)}/${isImage ? "upload-image" : "upload-file"}`, { method: "POST", body: form, signal: controller.signal }).then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.attachment?.id || !data.attachment?.url) throw new Error(data.error || "Could not attach this image. Remove it and try again.");
        if (mounted.current) update((items) => items.map((item) => item.id === id ? { ...item, status: "ready", url: data.attachment.url, attachment: data.attachment } : item));
        URL.revokeObjectURL(url); objectUrls.current.delete(url);
      }).catch((failure) => {
        if (mounted.current) update((items) => items.map((item) => item.id === id ? { ...item, status: "failed", error: failure.name === "AbortError" ? "Upload timed out. Remove and try again." : failure.message } : item));
      }).finally(() => { clearTimeout(timer); requests.current.delete(id); });
    }
  };
  const remove = (id: string) => {
    requests.current.get(id)?.abort();
    const url = imagesRef.current.find((item) => item.id === id)?.url;
    if (url && objectUrls.current.has(url)) { URL.revokeObjectURL(url); objectUrls.current.delete(url); }
    update((items) => items.filter((item) => item.id !== id));
  };
  return { images, add, remove, error,
    blocked: images.some((item) => item.status !== "ready"),
    attachments: images.flatMap((item) => item.attachment ? [item.attachment] : []),
    restore: (attachments: ChatAttachment[]) => update(() => attachments.map((attachment) => ({ id: attachment.id, name: attachment.name, url: attachment.url, kind: attachment.kind, status: "ready", attachment }))),
    clear: () => { update(() => []); setError(""); },
  };
}
