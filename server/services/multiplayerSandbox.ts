import { basename } from "path";
import { randomUUID } from "crypto";
import { closeSync, fchmodSync, fstatSync, lstatSync, openSync, readSync, unlinkSync, writeSync } from "fs";
import { checkLocalProject, LOCAL_PROJECT_CWD, type LocalProject } from "./localRunnerProjects";
import { captureCodexCheckpoint, readCodexCheckpoint, readCodexRolloutArchive, CODEX_CHECKPOINT_MAX_BYTES, CODEX_CHECKPOINT_VERSION } from "./codexCheckpoint";
import { parseClaudeConversation, parseCodexConversation } from "./chatTranscript";
import { goalFields, type GoalSnapshot } from "./chatGoal";
import { saveChatImage, readChatImage, resolveChatImages, withImagePaths, IMAGE_PROMPT_LABEL } from "./chatAttachments";
import { execFile } from "child_process";
import * as pty from "node-pty";
import { promisify } from "util";
import type { MultiplayerPreferences } from "./multiplayerStore";
import { MultiplayerError } from "./multiplayerStore";

const exec = promisify(execFile);
const IMAGE = "openui-multiplayer:1";
const DOCKER = process.env.OPENUI_DOCKER || "docker";
const LABEL = "openui.multiplayer=1";
const NAME = /^mp-[a-f0-9-]{36}$/;
export function sandboxNames(id: string) {
  if (!NAME.test(id)) throw new MultiplayerError("Invalid session", 404);
  return { container: id, proxy: `${id}-proxy`, network: `${id}-net`, home: `${id}-home`, workspace: `${id}-work` };
}
async function docker(args: string[], timeout = 20000) {
  return (await exec(DOCKER, args, { timeout, maxBuffer: 1024 * 1024 })).stdout.trim();
}
const limitArgs = ["--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=256", "--memory=2g", "--cpus=2", "--tmpfs=/tmp:rw,nosuid,nodev,size=256m", "--label", LABEL];
export class MultiplayerSandbox {
  private terminals = new Map<string, pty.IPty>();
  private buffers = new Map<string, string>();
  onOutput?: (id: string, data: string) => void;
  onExit?: (id: string) => void;

  async health() {
    try {
      const version = await docker(["version", "--format", "{{.Server.Version}}"], 5000);
      await docker(["image", "inspect", IMAGE], 5000);
      return { ready: true, version };
    } catch { return { ready: false, error: "Start Docker and run npm run multiplayer:image on the host." }; }
  }
  async create(id: string, prefs: MultiplayerPreferences, agent?: "claude" | "codex", handoff?: string) {
    return this.createIsolated(id, prefs, agent, handoff);
  }
  /** Trusted native call only. There is exactly one fixed project mount; no
   * remote request can add mounts or choose a host path. Starts no agent. */
  async createForLocalProject(id: string, prefs: MultiplayerPreferences, project: LocalProject) {
    checkLocalProject(project);
    try { await this.createIsolated(id, prefs, undefined, undefined, { ...project }); }
    catch (error) {
      if (error instanceof MultiplayerError) throw error;
      // Raw Docker errors include the chosen host path and full command.
      throw new MultiplayerError("Could not open the chosen local project. Check Docker and the folder's permissions.", 409);
    }
  }
  async validateLocalProject(id: string, project: LocalProject) {
    checkLocalProject(project);
    const info = await this.inspectRunner(id), n = sandboxNames(id);
    const mounts = info?.Mounts;
    const sourceMatches = (source: string) => source === project.path || (process.platform === "darwin" && source === `/host_mnt${project.path}`);
    if (!Array.isArray(mounts) || mounts.length !== 3 ||
        !mounts.some(m => m.Type === "bind" && sourceMatches(m.Source) && m.Destination === LOCAL_PROJECT_CWD && m.RW === true && m.Propagation === "rprivate") ||
        !mounts.some(m => m.Type === "volume" && m.Name === n.home && m.Destination === "/home/node") ||
        !mounts.some(m => m.Type === "volume" && m.Name === n.workspace && m.Destination === "/workspace") ||
        !info.HostConfig.Mounts?.some((m: any) => m.Type === "bind" && sourceMatches(m.Source) && m.Target === LOCAL_PROJECT_CWD && m.BindOptions?.NonRecursive === true)) throw new MultiplayerError("Reconnect the runner with its chosen local project", 409);
    return info;
  }
  private async createIsolated(id: string, prefs: MultiplayerPreferences, agent?: "claude" | "codex", handoff?: string, project?: LocalProject) {
    const n = sandboxNames(id);
    if (!(await this.health()).ready) throw new MultiplayerError("Start Docker and build the multiplayer image first", 409);
    try {
      await docker(["network", "create", "--internal", "--label", LABEL, n.network]);
      await docker(["run", "-d", "--name", n.proxy, ...limitArgs, "--user=1000:1000", "--network", "bridge", "--entrypoint=node", IMAGE, "/opt/openui/proxy.cjs"]);
      await docker(["network", "connect", n.network, n.proxy]);
      const info = JSON.parse(await docker(["inspect", n.proxy]))[0];
      const proxyIP = info.NetworkSettings.Networks[n.network].IPAddress;
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(proxyIP)) throw new Error("Proxy network unavailable");
      if (project) checkLocalProject(project);
      // Docker's --mount value is CSV, not shell syntax. Quote the entire
      // source field, including literal commas/quotes in a selected path.
      const projectArgs = project ? ["--mount", `type=bind,"source=${project.path.replace(/"/g, '""')}",target=${LOCAL_PROJECT_CWD},bind-recursive=disabled,bind-propagation=rprivate`] : [];
      await docker(["run", "-dit", "--name", n.container, ...limitArgs,
        "--cap-add=NET_ADMIN", "--cap-add=SETUID", "--cap-add=SETGID", "--cap-add=SETPCAP",
        "--network", n.network, "--env", `OPENUI_PROXY_IP=${proxyIP}`,
        "--mount", `type=volume,src=${n.home},dst=/home/node`, "--mount", `type=volume,src=${n.workspace},dst=/workspace`, ...projectArgs, IMAGE]);
      // The terminal exists only if the fixed firewall bootstrap finished successfully.
      for (let attempt = 0; attempt < 20; attempt++) {
        try { await docker(["exec", "--user=1000:1000", n.container, "tmux", "has-session", "-t", "workspace"]); break; }
        catch (error) { if (attempt === 19) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
      }
      if (project) {
        const info = await this.validateLocalProject(id, project);
        // A remote Docker context can show the same path on another machine.
        // Prove that this mount reads AND writes this actual local directory.
        const name = `.openui-project-check-${randomUUID()}`, path = `${project.path}/${name}`;
        const before = randomUUID(), after = randomUUID();
        const fd = openSync(path, "wx+", 0o600), inode = fstatSync(fd).ino;
        try {
          fchmodSync(fd, 0o666); // This new random proof file only; never chmod the project.
          writeSync(fd, before, 0, "utf8");
          await docker(["exec", "--user=1000:1000", info.Id, "node", "-e", "const fs=require('fs'),p=process.argv[1];if(fs.readFileSync(p,'utf8')!==process.argv[2])throw Error('Different local project');fs.writeFileSync(p,process.argv[3]);", `${LOCAL_PROJECT_CWD}/${name}`, before, after]);
          const proof = Buffer.alloc(Buffer.byteLength(after));
          if (fstatSync(fd).size !== proof.length || readSync(fd, proof, 0, proof.length, 0) !== proof.length || proof.toString() !== after) throw new MultiplayerError("The runner is not connected to this computer's project", 409);
          checkLocalProject(project);
        } finally {
          closeSync(fd);
          try { checkLocalProject(project); if (lstatSync(path).ino === inode) unlinkSync(path); } catch { /* Never remove a replacement file. */ }
        }
      }
      // Per-session instructions, passed as data rather than shell text. No host credentials.
      const instructions = (prefs.instructions || "Use this private workspace for the task.") + (handoff ? "\nThe user shared a task note in HANDOFF.md. Read it as task context within this session." : "");
      const content = Buffer.from(instructions).toString("base64");
      await docker(["exec", "--user=1000:1000", n.container, "node", "-e",
        "const fs=require('fs');const text=Buffer.from(process.argv[1],'base64');fs.writeFileSync('/workspace/AGENTS.md',text);fs.writeFileSync('/workspace/CLAUDE.md',text);", content]);
      if (handoff) await docker(["exec", "--user=1000:1000", n.container, "node", "-e",
        "require('fs').writeFileSync('/workspace/HANDOFF.md',Buffer.from(process.argv[1],'base64'));", Buffer.from(handoff).toString("base64")]);
      if (agent) {
        if (!["claude", "codex"].includes(agent) || (prefs.model && !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(prefs.model))) throw new MultiplayerError("Invalid agent defaults");
        const command = `${agent === "codex" ? "node /opt/openui/codex-permissions.cjs run" : agent}${prefs.model ? ` --model '${prefs.model}'` : ""}`;
        await docker(["exec", "--user=1000:1000", n.container, "tmux", "send-keys", "-t", "workspace", "-l", command]);
        await docker(["exec", "--user=1000:1000", n.container, "tmux", "send-keys", "-t", "workspace", "Enter"]);
      }
    } catch (error) {
      await this.remove(id).catch(() => {});
      throw error;
    }
  }
  async attach(id: string) {
    if (this.terminals.has(id)) return;
    const n = sandboxNames(id);
    // Never reattach to a stopped or replaced container or drop into a host shell.
    const info = JSON.parse(await docker(["inspect", n.container]))[0];
    if (!info.State.Running || info.Config.Labels?.["openui.multiplayer"] !== "1") throw new MultiplayerError("Session stopped. Start a new session.", 409);
    const terminal = pty.spawn(DOCKER, ["exec", "-it", "--user=1000:1000", "--env=HOME=/home/node", n.container, "tmux", "attach-session", "-t", "workspace"], {
      name: "xterm-256color", cols: 100, rows: 30,
      // Only the docker client runs on the host. There is no parent shell to escape to.
      env: { PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin", HOME: process.env.HOME, TERM: "xterm-256color" },
    });
    this.terminals.set(id, terminal);
    terminal.onData(data => { this.buffers.set(id, ((this.buffers.get(id) || "") + data).slice(-128000)); this.onOutput?.(id, data); });
    terminal.onExit(() => { if (this.terminals.get(id) === terminal) this.terminals.delete(id); this.onExit?.(id); });
  }
  private async agentRunning(id: string, agent: string) {
    const command = await docker(["exec", "--user=1000:1000", sandboxNames(id).container, "tmux", "display-message", "-p", "-t", "workspace", "#{pane_current_command}"]);
    return agent === "claude" ? /^(claude|node)$/.test(command) : /^(codex|node)$/.test(command);
  }
  async messages(id: string, agent: string) {
    const root = agent === "claude" ? "/home/node/.claude/projects" : "/home/node/.codex/sessions";
    const wire = await docker(["exec", "--user=1000:1000", sandboxNames(id).container, "node", "-e", `
      const fs=require('fs'),path=require('path');let latest,seen=0,raw="",goalSnapshot;
      function walk(dir,depth=0){if(depth>6||seen>10000)return;for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(++seen>10000)break;const p=path.join(dir,e.name);if(e.isDirectory())walk(p,depth+1);else if(e.isFile()&&e.name.endsWith('.jsonl')){const st=fs.statSync(p);if(!latest||st.mtimeMs>latest.time)latest={path:p,time:st.mtimeMs,size:st.size};}}}
      if(fs.existsSync(process.argv[1]))walk(process.argv[1]);if(latest){const fd=fs.openSync(latest.path,'r'),start=Math.max(0,latest.size-500000),b=Buffer.alloc(latest.size-start);fs.readSync(fd,b,0,b.length,start);fs.closeSync(fd);const text=b.toString();raw=start?text.slice(text.indexOf('\\n')+1):text;try{goalSnapshot=require('/opt/openui/codex-goal.cjs').readGoal('/home/node/.codex',path.basename(latest.path).slice(-42,-6));}catch{}}process.stdout.write(JSON.stringify({raw,goalSnapshot}));
    `, root]);
    let raw = wire, goalSnapshot: GoalSnapshot | undefined;
    try { const value = JSON.parse(wire); if (typeof value.raw === "string") { raw = value.raw; goalSnapshot = value.goalSnapshot; } } catch { /* Older transcript transport. */ }
    const parsed = agent === "claude" ? { messages: parseClaudeConversation(raw), working: undefined, goal: null } : parseCodexConversation(raw);
    const messages = parsed.messages.map(message => {
      if (message.role !== "user" || !message.text?.includes(IMAGE_PROMPT_LABEL)) return message;
      const split = message.text.lastIndexOf(IMAGE_PROMPT_LABEL);
      const attachments = message.text.slice(split + IMAGE_PROMPT_LABEL.length).split("\n").filter(path => /^\/workspace\/\.openui-images\/[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(path)).map((path, index) => ({ id: basename(path), name: `Image ${index + 1}`, filePath: "", url: "" }));
      return attachments.length ? { ...message, text: message.text.slice(0, split), attachments } : message;
    });
    const running = await this.agentRunning(id, agent);
    return { available: !!raw || running, state: raw || running ? "ready" : "connecting", messages, working: parsed.working, ...goalFields(goalSnapshot, parsed.goal) };
  }
  async prompt(id: string, agent: string, text: string, attachments: string[] = []) {
    if (!await this.agentRunning(id, agent)) throw new MultiplayerError("Open the agent on its host first", 409);
    const paths = resolveChatImages(id, attachments).map(path => `/workspace/.openui-images/${basename(path)}`);
    await this.attach(id);
    this.input(id, `\x1b[200~${withImagePaths(text, paths).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")}\x1b[201~`);
    await new Promise(resolve => setTimeout(resolve, 80));
    this.input(id, "\r");
  }
  async upload(id: string, form: FormData) {
    const file = form.get("image");
    if (!file || typeof file === "string") throw new MultiplayerError("Choose an image");
    const attachment = await saveChatImage(id, file);
    const container = sandboxNames(id).container;
    await docker(["exec", "--user=1000:1000", container, "mkdir", "-p", "/workspace/.openui-images"]);
    // Stream only the explicitly uploaded image as data. No root helper or host mount.
    await new Promise<void>((resolve, reject) => {
      const child = execFile(DOCKER, ["exec", "-i", "--user=1000:1000", container, "node", "-e", "const fs=require('fs');const target=fs.createWriteStream(process.argv[1],{flags:'wx',mode:384});process.stdin.pipe(target);target.on('error',()=>process.exit(1));", `/workspace/.openui-images/${attachment.id}`], { timeout: 20000, maxBuffer: 1024 * 1024 }, error => error ? reject(error) : resolve());
      child.stdin?.on("error", () => {});
      child.stdin?.end(readChatImage(id, attachment.id).bytes);
    });
    return { attachment };
  }
  async image(id: string, imageId: string) {
    const { bytes, type } = readChatImage(id, imageId);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": type } });
  }
  replay(id: string) { return this.buffers.get(id) || ""; }
  input(id: string, data: string) { this.terminals.get(id)?.write(data); }
  resize(id: string, cols: number, rows: number) { this.terminals.get(id)?.resize(cols, rows); }
  async pause(id: string, paused: boolean) { await docker([paused ? "pause" : "unpause", sandboxNames(id).container]); }
  async inspectRunner(id: string) {
    const name = sandboxNames(id).container;
    // A successful list is required to establish absence. A Docker failure is
    // never interpreted as a stopped runner.
    const ids = await docker(["container", "ls", "-a", "--no-trunc", "--filter", `name=^/${name}$`, "--format", "{{.ID}}"]);
    if (!ids) return null;
    if (!/^[a-f0-9]{64}$/.test(ids)) throw new MultiplayerError("Runner identity is ambiguous", 409);
    const info = JSON.parse(await docker(["inspect", ids]))[0];
    if (info.Config.Labels?.["openui.multiplayer"] !== "1") throw new MultiplayerError("This is not an OpenUI isolated runner", 409);
    return info;
  }
  async codexThread(id: string, containerId: string) {
    const info = await this.inspectRunner(id);
    if (!info || info.Id !== containerId || !info.State.Running || info.State.Paused) throw new MultiplayerError("Reconnect this session's running computer", 409);
    return JSON.parse(await docker(["exec", "--user=1000:1000", containerId, "node", "-e", `
      const fs=require('fs'),path=require('path'),root='/home/node/.codex/sessions',files=[];let seen=0;
      function walk(dir,depth=0){if(depth>6||fs.lstatSync(dir).isSymbolicLink())throw Error('Invalid native history directory');for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(++seen>10000)throw Error('History search limit');const p=path.join(dir,e.name);if(e.isDirectory())walk(p,depth+1);else if(e.isFile()&&e.name.endsWith('.jsonl'))files.push(p);}}
      if(fs.existsSync(root))walk(root);if(files.length!==1)throw Error('Choose a runner with exactly one saved native thread');
      const fd=fs.openSync(files[0],'r'),size=fs.fstatSync(fd).size;if(size>33554432)throw Error('Native checkpoint exceeds 32 MB');const b=Buffer.alloc(size);let length;try{length=fs.readSync(fd,b,0,b.length,0);}finally{fs.closeSync(fd);}
      const text=b.subarray(0,length).toString('utf8'),end=text.indexOf('\\n');if(end<0)throw Error('Missing native identity');const row=JSON.parse(text.slice(0,end)),p=row.payload;
      if(row.type!=='session_meta'||!p||!/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(p.id)||(p.session_id&&p.session_id!==p.id)||typeof p.cwd!=='string')throw Error('Unknown native thread');
      process.stdout.write(JSON.stringify({nativeId:p.id,path:files[0],cwd:p.cwd}));
    `]));
  }
  async frozenCodexCheckpoint(id: string, nativeId: string, path: string, containerId: string) {
    if (!/^\/home\/node\/\.codex\/sessions\/[A-Za-z0-9T:._/-]+\.jsonl$/.test(path) || path.split("/").includes("..")) throw new MultiplayerError("Invalid native checkpoint path");
    const info = await this.inspectRunner(id);
    if (!info || info.Id !== containerId || !info.State.Paused) throw new MultiplayerError("The exact source runner must remain frozen", 409);
    const { stdout } = await exec(DOCKER, ["cp", `${containerId}:${path}`, "-"], { encoding: "buffer", timeout: 20000, maxBuffer: CODEX_CHECKPOINT_MAX_BYTES + 131072 });
    return captureCodexCheckpoint(readCodexRolloutArchive(stdout), nativeId);
  }
  async retireRunner(id: string, containerId: string) {
    sandboxNames(id);
    if (!/^[a-f0-9]{64}$/.test(containerId)) throw new MultiplayerError("Invalid runner identity");
    const existing = await docker(["container", "ls", "-a", "--no-trunc", "--filter", `id=${containerId}`, "--format", "{{.ID}}"]);
    if (!existing) return;
    const info = JSON.parse(await docker(["inspect", containerId]))[0];
    if (info.Config.Labels?.["openui.multiplayer"] !== "1" || info.Name !== `/${id}`) throw new MultiplayerError("Runner identity changed", 409);
    await docker(["rm", "-f", containerId]);
    if (await docker(["container", "ls", "-a", "--no-trunc", "--filter", `id=${containerId}`, "--format", "{{.ID}}"])) throw new MultiplayerError("The old runner has not stopped", 503);
    this.terminals.get(id)?.kill(); this.terminals.delete(id); this.buffers.delete(id);
    // Project/login volumes remain local. Retirement is not file deletion.
  }
  /** Internal handoff primitive. The whole source container remains paused on
   * success, including background commands. The coordinator must either resume
   * that source on cancellation or retire it before activating a destination. */
  async checkpointCodex(id: string, nativeId: string) {
    const n = sandboxNames(id);
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(nativeId)) throw new MultiplayerError("Invalid native Codex session");
    const info = JSON.parse(await docker(["inspect", n.container]))[0];
    if (!info.State.Running || info.State.Paused || info.Config.Labels?.["openui.multiplayer"] !== "1") throw new MultiplayerError("Prepare the checkpoint on its running isolated host", 409);
    const path = await docker(["exec", "--user=1000:1000", n.container, "node", "-e", `
      const fs=require('fs'),path=require('path'),root='/home/node/.codex/sessions',matches=[];let seen=0;
      function walk(dir,depth=0){if(depth>6)throw Error('Session search limit');for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(++seen>10000)throw Error('Session search limit');const p=path.join(dir,e.name);if(e.isDirectory())walk(p,depth+1);else if(e.isFile()&&e.name.endsWith('-'+process.argv[1]+'.jsonl'))matches.push(p);}}
      if(fs.existsSync(root)&&!fs.lstatSync(root).isSymbolicLink())walk(root);if(matches.length!==1)throw Error('Choose an exact saved native session');process.stdout.write(matches[0]);
    `, nativeId]);
    let frozen = false;
    try {
      await this.pause(id, true); frozen = true;
      const { stdout } = await exec(DOCKER, ["cp", `${n.container}:${path}`, "-"], { encoding: "buffer", timeout: 20000, maxBuffer: CODEX_CHECKPOINT_MAX_BYTES + 131072 });
      return captureCodexCheckpoint(readCodexRolloutArchive(stdout), nativeId);
    } catch (error) {
      if (frozen) await this.pause(id, false);
      throw error;
    }
  }
  /** Stage one checked conversation in a fresh isolated destination. This does
   * not start an agent, copy a login, or claim that project files have arrived. */
  async stageCodexCheckpoint(id: string, value: unknown, options: { retrySame?: boolean; containerId?: string } = {}) {
    const n = sandboxNames(id), { checkpoint, raw } = readCodexCheckpoint(value);
    const info = JSON.parse(await docker(["inspect", n.container]))[0];
    if (!info.State.Running || info.State.Paused || info.Config.Labels?.["openui.multiplayer"] !== "1") throw new MultiplayerError("The receiving isolated host is unavailable", 409);
    if (options.containerId && info.Id !== options.containerId) throw new MultiplayerError("The receiving runner changed", 409);
    if (await docker(["exec", "--user=1000:1000", n.container, "codex", "--version"]) !== `codex-cli ${CODEX_CHECKPOINT_VERSION}`) throw new MultiplayerError("Both computers need the supported Codex version", 409);
    const path = `/home/node/.codex/sessions/${checkpoint.fileName}`;
    await new Promise<void>((resolve, reject) => {
      const child = execFile(DOCKER, ["exec", "-i", "--user=1000:1000", n.container, "node", "-e", `
        const fs=require('fs'),crypto=require('crypto');const roots=['/home/node/.codex','/home/node/.codex/sessions'];
        for(const root of roots){if(fs.existsSync(root)&&(!fs.lstatSync(root).isDirectory()||fs.lstatSync(root).isSymbolicLink()))throw Error('Choose a fresh isolated agent home');fs.mkdirSync(root,{recursive:true,mode:448});}
        const existing=fs.readdirSync(roots[1]);
        if(existing.length){if(process.argv[4]!=='retry'||existing.length!==1||existing[0]!==require('path').basename(process.argv[1]))throw Error('The receiving host already has a saved session');const st=fs.lstatSync(process.argv[1]);if(!st.isFile()||st.isSymbolicLink()||st.size!==Number(process.argv[2])||crypto.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex')!==process.argv[3])throw Error('Staged checkpoint changed');process.exit(0);}
        const target=process.argv[1],expected=Number(process.argv[2]),parts=[];let size=0;
        process.stdin.on('data',part=>{size+=part.length;if(size>expected)process.exit(1);parts.push(part);});
        process.stdin.on('end',()=>{const raw=Buffer.concat(parts);if(size!==expected||crypto.createHash('sha256').update(raw).digest('hex')!==process.argv[3])process.exit(1);const fd=fs.openSync(target,'wx',384);try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}});
      `, path, String(raw.length), checkpoint.sha256, options.retrySame ? "retry" : "new"], { timeout: 20000, maxBuffer: 8192 }, error => error ? reject(new Error("The native checkpoint could not be staged in a fresh isolated host")) : resolve());
      child.stdin?.on("error", () => {}); child.stdin?.end(raw);
    });
    return { nativeId: checkpoint.nativeId, path, cwd: "/workspace", sourceCwd: checkpoint.sourceCwd, state: "staged" as const };
  }
  async remove(id: string, options: { keepHome?: boolean } = {}) {
    const n = sandboxNames(id);
    this.terminals.get(id)?.kill(); this.terminals.delete(id); this.buffers.delete(id);
    await docker(["rm", "-f", n.container, n.proxy]).catch(() => {});
    await docker(["network", "rm", n.network]).catch(() => {});
    // Only these generated per-session volumes are eligible for deletion.
    const deletedVolumes = options.keepHome ? [n.workspace] : [n.home, n.workspace];
    await docker(["volume", "rm", ...deletedVolumes]).catch(() => {});
    // Keep the ownership record if cleanup failed, so its owner can retry.
    const [containers, networks, volumes] = await Promise.all([
      docker(["container", "ls", "-a", "--format", "{{.Names}}"]),
      docker(["network", "ls", "--format", "{{.Name}}"]),
      docker(["volume", "ls", "--format", "{{.Name}}"]),
    ]);
    if (containers.split("\n").some(name => [n.container, n.proxy].includes(name)) || networks.split("\n").includes(n.network) || volumes.split("\n").some(name => deletedVolumes.includes(name))) {
      throw new MultiplayerError("Some session files could not be deleted. Try deleting the session again.", 409);
    }
  }
  close() { for (const terminal of this.terminals.values()) terminal.kill(); this.terminals.clear(); }
}
