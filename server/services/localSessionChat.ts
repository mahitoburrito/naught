export interface LocalChatSession { sessionId: string; name: string; agent: "claude" | "codex"; status: string }
export interface LocalChatBridge {
  info(id: string): Promise<LocalChatSession | undefined>;
  messages(id: string): Promise<any>;
  prompt(id: string, text: string, attachments?: string[]): Promise<void>;
  image(id: string, imageId: string): Promise<Response>;
  upload(id: string, body: FormData): Promise<any>;
}

/** A fixed loopback bridge with five allowed operations, never a URL proxy. */
export class LocalSessionChat implements LocalChatBridge {
  constructor(private port: number) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid desktop port");
  }
  private async request(path: string, method = "GET", body?: string | FormData, contentType?: string) {
    const origin = `http://127.0.0.1:${this.port}`;
    const response = await fetch(origin + "/api/sessions" + path, { method, body, headers: { Origin: origin, ...(contentType ? { "Content-Type": contentType } : {}) }, signal: AbortSignal.timeout(10000), redirect: "error" });
    if (!response.ok) throw new Error("The shared chat is unavailable on its host");
    return response;
  }
  async info(id: string) {
    const sessions = await (await this.request("")).json() as any[];
    const session = sessions.find(item => item.sessionId === id && /claude|codex/i.test(item.agentId));
    if (!session) return undefined;
    return { sessionId: id, name: session.customName || session.agentName, agent: session.agentId.includes("claude") ? "claude" as const : "codex" as const, status: session.status };
  }
  async messages(id: string) { return (await this.request(`/${encodeURIComponent(id)}/messages`)).json(); }
  async prompt(id: string, text: string, attachments: string[] = []) { await this.request(`/${encodeURIComponent(id)}/prompt`, "POST", JSON.stringify({ text, attachments }), "application/json"); }
  async image(id: string, imageId: string) { return this.request(`/${encodeURIComponent(id)}/images/${encodeURIComponent(imageId)}`); }
  async upload(id: string, body: FormData) { return (await this.request(`/${encodeURIComponent(id)}/upload-image`, "POST", body)).json(); }
}
