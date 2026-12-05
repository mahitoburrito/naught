import { app, BrowserWindow, Menu, shell, dialog, ipcMain, type MenuItemConstructorOptions } from "electron";
import { join } from "path";
import { hostname } from "os";
import { existsSync, readFileSync, lstatSync } from "fs";
import { startServer, configureNativeFileSync, configureDesktopConnections, configureDesktopSources, desktopLocalSourceAccess, desktopLocalSourceSessions, localMultiplayerOrigin } from "../server/index";
import { DesktopLocalRunners } from "../server/services/desktopLocalRunners";
import { DesktopLocalSources } from "../server/services/desktopLocalSources";
import { LocalSessionChat } from "../server/services/localSessionChat";
import { publishFromAgentDesktop } from "../server/services/desktopPublishing";
import { NativeFileSync, parseKeepLink, type KeepRequest } from "../server/services/nativeFileSync";
import { DesktopConnections, parseDesktopOpenLink, type DesktopOpenRequest } from "../server/services/desktopConnections";
import { getActiveSessionCount } from "../server/services/sessionManager";
import { autoUpdater } from "electron-updater";
import { initPRBE, cleanupPRBE } from "./prbe";
import { destroyBrowserView, registerBrowserViewIpc } from "./browserView";
import { startMacAutoUpdater, installPendingUpdateOnQuit } from "./macUpdater";
import { keepAwakeEnabled, setKeepAwake, startKeepAwake, stopKeepAwake } from "./keepAwake";
import { openServerWindow, closeServerWindow, isServerWindow } from "./serverWindow";

// A new display name must not move existing chats, cookies, or saved logins.
const existingUserData = app.getPath("userData");
const existingSessionData = app.getPath("sessionData");
app.setName("Pane");
app.setPath("userData", existingUserData);
app.setPath("sessionData", existingSessionData);

function installPaneMenu() {
  const startChat = (agent: "choose" | "claude" | "codex" | "gemini" | "again") => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
    mainWindow.webContents.focus();
    mainWindow.webContents.send("pane:new-agent", agent);
  };
  const shortcut = (action: "focus" | "close-pane" | "delete-chat") => {
    // In the server's window ⌘W closes that window. Its agents run on the
    // server, so nothing stops.
    const front = BrowserWindow.getFocusedWindow();
    if (action === "close-pane" && isServerWindow(front)) { front!.close(); return; }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send("pane:shortcut", action);
  };
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    { label: "File", submenu: [
      { label: "New Agent…", accelerator: "CmdOrCtrl+N", click: () => startChat("choose") },
      { label: "New Chat with Last Setup", accelerator: "CmdOrCtrl+Shift+N", click: () => startChat("again") },
      { label: "New Claude Code Chat", accelerator: "CmdOrCtrl+Shift+1", click: () => startChat("claude") },
      { label: "New Codex Chat", accelerator: "CmdOrCtrl+Shift+2", click: () => startChat("codex") },
      { label: "New Gemini Chat", accelerator: "CmdOrCtrl+Shift+3", click: () => startChat("gemini") },
      { type: "separator" },
      // Pane from a computer that stays on, in its own unprivileged window.
      { label: "Connect to a Server…", click: () => { openServerWindow(); } },
      { type: "separator" },
      { label: "Add to Focus…", accelerator: "CmdOrCtrl+O", click: () => shortcut("focus") },
      // ⌘W closes the chat pane in front, not the window: closing the window
      // quits Pane and stops every agent.
      { label: "Close Chat Pane", accelerator: "CmdOrCtrl+W", click: () => shortcut("close-pane") },
      { label: "Delete Chat…", accelerator: "CmdOrCtrl+Shift+Backspace", click: () => shortcut("delete-chat") },
      { type: "separator" },
      { label: "Keep Mac Awake While Agents Run", type: "checkbox", checked: keepAwakeEnabled(), click: item => setKeepAwake(item.checked, getActiveSessionCount()) },
      { type: "separator" },
      process.platform === "darwin" ? { label: "Close Window", accelerator: "Cmd+Shift+W", role: "close" as const } : { role: "quit" as const },
    ] },
    { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Load built-in default config (bundled API keys for production)
function loadDefaultConfig() {
  try {
    const configPath = join(app.getAppPath(), "resources", "default-config.json");
    if (existsSync(configPath)) {
      const config = JSON.parse(readFileSync(configPath, "utf-8"));
      if (config.prbeApiKey && !process.env.PRBE_API_KEY) {
        process.env.PRBE_API_KEY = config.prbeApiKey;
      }
    }
  } catch (e) {
    // Default config not available — user can still configure manually
  }
}
loadDefaultConfig();
const paneBrowserMcp = app.isPackaged ? join(process.resourcesPath,"bin","pane-browser-mcp") : join(app.getAppPath(),"bin","pane-browser-mcp.cjs");
if(existsSync(paneBrowserMcp)) process.env.PANE_BROWSER_MCP = paneBrowserMcp;


let mainWindow: BrowserWindow | null = null;
let serverPort = Number(process.env.PORT) || 6968;
const isDev = process.env.NODE_ENV === "development" || !app.isPackaged;
const linkScheme = process.env.OPENUI_LINK_SCHEME || "openui";
let fileSync: NativeFileSync | undefined;
let desktopConnections: DesktopConnections | undefined;
let localRunners: DesktopLocalRunners | undefined;
let localSources: DesktopLocalSources | undefined;
let trustedRendererOrigin: string | undefined;
const pendingKeeps: KeepRequest[] = [];
const pendingOpens: DesktopOpenRequest[] = [];
function handleKeepLink(url: string) {
  try {
    if (new URL(url).hostname === "open") {
      const request = parseDesktopOpenLink(url, linkScheme);
      if (desktopConnections) desktopConnections.open(request);
      else if (pendingOpens.length < 20) pendingOpens.push(request);
    } else {
      const request = parseKeepLink(url, linkScheme);
      if (fileSync) void fileSync.keep(request).catch(() => {});
      else if (pendingKeeps.length < 20) pendingKeeps.push(request);
    }
    if (mainWindow && !mainWindow.isDestroyed()) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  } catch { /* Other app links cannot trigger filesystem or shell actions. */ }
}
// macOS can deliver its launch URL before app.ready.
app.on("open-url", (event, url) => { event.preventDefault(); handleKeepLink(url); });
const primaryInstance = process.platform === "darwin" || !app.isPackaged || app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on("second-instance", (_event, args) => { for (const arg of args) if (arg.startsWith(`${linkScheme}://`)) handleKeepLink(arg); });

// CI release builds carry resources/build-info.json with channel "release"
// (written by the release workflow); local `npm run pack` builds don't.
function isReleaseChannelBuild(): boolean {
  try {
    const infoPath = join(app.getAppPath(), "resources", "build-info.json");
    if (existsSync(infoPath)) {
      return JSON.parse(readFileSync(infoPath, "utf-8")).channel === "release";
    }
  } catch (e) {
    // Treat unreadable build info as a local build
  }
  return false;
}

// Auto-update is ON by default for CI release builds, OFF for local
// source builds (so a patched daily-driver build doesn't overwrite itself
// with the public upstream release). Overrides:
//   OPENUI_ENABLE_AUTO_UPDATE=true   force on (e.g. a local build that wants upstream)
//   OPENUI_DISABLE_AUTO_UPDATE=true  force off
const autoUpdateEnabled =
  !isDev &&
  process.env.OPENUI_DISABLE_AUTO_UPDATE !== "true" &&
  (isReleaseChannelBuild() || process.env.OPENUI_ENABLE_AUTO_UPDATE === "true");

function createWindow() {
  const vitePort = process.env.VITE_PORT || 5173;
  const rendererUrl = isDev
    ? `http://localhost:${vitePort}`
    : `http://localhost:${serverPort}`;
  const rendererOrigin = new URL(rendererUrl).origin;
  trustedRendererOrigin = rendererOrigin;

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "Pane",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 16 },
    // One native behind-window material gives the canvas a real macOS blur.
    // The renderer only adds a faint tint, so colors below still come through.
    transparent: process.platform === "darwin",
    vibrancy: process.platform === "darwin" ? "under-window" : undefined,
    visualEffectState: process.platform === "darwin" ? "active" : undefined,
    backgroundColor: process.platform === "darwin" ? "#00000000" : "#0a0a0a",
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    const primary = process.platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
    const agentKey = input.key.toLowerCase() === "n"
      || input.shift && ["Digit1", "Digit2", "Digit3"].includes(input.code);
    if (input.type === "keyDown" && input.isAutoRepeat && primary && !input.alt && agentKey) event.preventDefault();
  });

  const openLink = (url: string) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      const target = new URL(url);
      if (target.protocol === `${linkScheme}:`) { handleKeepLink(url); return; }
      if (target.protocol === "http:" || target.protocol === "https:") {
        mainWindow.webContents.send("browser:open-requested", target.toString());
        return;
      }
      if (target.protocol === "mailto:" || target.protocol === "tel:") {
        void shell.openExternal(target.toString());
      }
    } catch {
      // Ignore malformed links instead of letting them replace the app.
    }
  };

  // Keep links inside Pane's browser dock. New-window links and normal
  // same-tab links take different Electron paths, so guard both of them.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin === rendererOrigin) return;
    } catch {
      // A malformed URL is never allowed to replace the renderer.
    }
    event.preventDefault();
    openLink(url);
  });
  registerBrowserViewIpc(mainWindow);

  const publishFullscreenState = (isFullscreen: boolean) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (process.platform === "darwin") {
      // There is no useful window behind a macOS fullscreen space. Use the
      // renderer's solid system surface there, then restore glass on exit.
      mainWindow.setVibrancy(isFullscreen ? null : "under-window");
    }
    mainWindow.webContents.send("window:fullscreen-changed", isFullscreen);
  };

  mainWindow.on("enter-full-screen", () => publishFullscreenState(true));
  mainWindow.on("leave-full-screen", () => publishFullscreenState(false));
  mainWindow.webContents.on("did-finish-load", () => {
    publishFullscreenState(mainWindow?.isFullScreen() ?? false);
  });

  if (isDev) {
    // In dev mode, load from Vite dev server
    mainWindow.loadURL(rendererUrl);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    // In production, load from the embedded server
    mainWindow.loadURL(rendererUrl);
  }

  mainWindow.on("close", (e) => {
    const activeCount = getActiveSessionCount();
    if (activeCount > 0) {
      const choice = dialog.showMessageBoxSync(mainWindow!, {
        type: "warning",
        title: "Quit Pane?",
        message: `You have ${activeCount} active session${activeCount === 1 ? "" : "s"} running.`,
        detail: "Quitting will stop all sessions and shut down the server.",
        buttons: ["Quit", "Cancel"],
        defaultId: 1,
        cancelId: 1,
      });
      if (choice === 1) {
        e.preventDefault();
        return;
      }
    }
    destroyBrowserView();
    // Closing this window quits Pane, so the server's window goes with it.
    closeServerWindow();
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  if (app.isPackaged) app.setAsDefaultProtocolClient(linkScheme);
  desktopConnections = new DesktopConnections(process.env.OPENUI_CONNECTIONS_DIR || join(app.getPath("home"), ".openui-connections"));
  configureDesktopConnections(desktopConnections);
  desktopConnections.on("change", value => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:connections", value); });
  localRunners = new DesktopLocalRunners({
    connections: desktopConnections,
    directory: process.env.OPENUI_RUNNERS_DIR || join(app.getPath("home"), ".openui-runners"),
    name: hostname().replace(/\.local$/, "").slice(0, 100),
    syncedItems: () => fileSync?.items() || [],
    publishItem: (account, input, deadline, check) => {
      if (!fileSync) throw new Error("File sync is starting. Try again shortly.");
      return publishFromAgentDesktop(fileSync, account, input, deadline, check);
    },
    keepItem: (input, check) => {
      if (!fileSync) throw new Error("File sync is starting. Try again shortly.");
      return fileSync.keepInProject(input, check);
    },
    chooseFolder: async chat => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const result = await dialog.showOpenDialog(mainWindow, { title: `Run ${chat.name} here`, buttonLabel: "Use this folder", defaultPath: chat.suggestedPath, properties: ["openDirectory"], message: "People in this chat can ask its agent to read and edit this folder. Choose only the project you want to use." });
      return result.canceled ? undefined : result.filePaths[0];
    },
    openBrowser: url => shell.openExternal(url),
  });
  localRunners.on("change", value => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("runner:state", value); });
  fileSync = new NativeFileSync({
    openBrowser: async url => { if (!await desktopConnections!.approveFilePairing(url)) await shell.openExternal(url); },
    notify: notice => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("file-sync:notice", notice); },
    openLocal: async path => {
      if (mainWindow && !mainWindow.isDestroyed()) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
      if (/\.(md|markdown)$/i.test(path) && lstatSync(path).isFile()) {
        const response = await fetch(`http://localhost:${serverPort}/api/files/open-markdown`, { method: "POST", headers: { Origin: `http://localhost:${serverPort}`, "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
        if (response.ok) return;
      }
      // Reveal other files; never execute a downloaded file or HTML document.
      shell.showItemInFolder(path);
    },
  });
  configureNativeFileSync(fileSync);
  // Set the launch CWD to the user's home directory by default
  process.env.LAUNCH_CWD = process.env.LAUNCH_CWD || app.getPath("home");

  // Start the embedded server
  try {
    serverPort = await startServer();
    localSources = new DesktopLocalSources({ connections: desktopConnections, directory: join(process.env.OPENUI_RUNNERS_DIR || join(app.getPath("home"), ".openui-runners"), "sources"), name: hostname().replace(/\.local$/, "").slice(0, 100), chat: new LocalSessionChat(serverPort), access: desktopLocalSourceAccess, enumerate: desktopLocalSourceSessions });
    configureDesktopSources(localSources);
    console.log(`[electron] Server started on port ${serverPort}`);
  } catch (err) {
    // Probe Agent Error Log Trigger
    console.error("[PRBE_ERROR_5di1QF] [electron] Failed to start server:", err);
    dialog.showErrorBox(
      "Server Error",
      "Failed to start the embedded server. The application may not work correctly."
    );
  }

  ipcMain.handle("window:is-fullscreen", (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false;
  });

  createWindow();
  // Read the saved choice before the menu draws its checkbox.
  startKeepAwake(getActiveSessionCount);
  installPaneMenu();
  const trustedRunnerWindow = (event: Electron.IpcMainInvokeEvent) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || new URL(event.senderFrame.url).origin !== trustedRendererOrigin) throw new Error("Untrusted Pane window");
  };
  ipcMain.handle("desktop:connect-local", async (event, input) => {
    trustedRunnerWindow(event);
    if (!input || Object.keys(input).length !== 1 || !/^[a-f0-9-]{36}$/.test(input.accountId)) throw new Error("Use your current Pane sign-in");
    if (desktopConnections!.active) return { connected: true };
    const contents = event.sender, origin = await localMultiplayerOrigin(); trustedRunnerWindow(event);
    const readCookie = async () => (await contents.session.cookies.get({ url: trustedRendererOrigin!, name: "openui_multiplayer" }))[0];
    const cookie = await readCookie();
    if (!cookie?.expirationDate) throw new Error("Sign into Pane first");
    await desktopConnections!.adoptLocal({ origin, accountId: input.accountId, cookie: `openui_multiplayer=${cookie.value}`, expiresAt: cookie.expirationDate * 1000, quiet: true }, async () => {
      trustedRunnerWindow(event); return (await readCookie())?.value === cookie.value;
    });
    return { connected: true };
  });
  ipcMain.handle("runner:state", (event, input) => { trustedRunnerWindow(event); return localRunners!.snapshot(input); });
  ipcMain.handle("runner:project", (event, input) => { trustedRunnerWindow(event); return localRunners!.project(input); });
  ipcMain.handle("runner:run-here", async (event, input) => {
    trustedRunnerWindow(event);
    // Validate IDs before any native cookie lookup. The renderer never supplies
    // a path, cookie, login URL or receiving host address.
    localRunners!.snapshot(input);
    if (!desktopConnections!.active) {
      const contents = event.sender, origin = await localMultiplayerOrigin();
      trustedRunnerWindow(event);
      const readCookie = async () => (await contents.session.cookies.get({ url: trustedRendererOrigin!, name: "openui_multiplayer" }))[0];
      const cookie = await readCookie();
      if (!cookie?.expirationDate) throw new Error("Sign into this local Pane chat first");
      await desktopConnections!.adoptLocal({ origin, item: input.sessionId, accountId: input.accountId, cookie: `openui_multiplayer=${cookie.value}`, expiresAt: cookie.expirationDate * 1000 }, async () => {
        trustedRunnerWindow(event); return (await readCookie())?.value === cookie.value;
      });
    }
    trustedRunnerWindow(event); return localRunners!.start(input);
  });
  ipcMain.handle("runner:cancel", (event, input) => { trustedRunnerWindow(event); return localRunners!.cancel(input); });
  ipcMain.handle("runner:open-sign-in", (event, input) => { trustedRunnerWindow(event); return localRunners!.openSignIn(input); });
  ipcMain.handle("file-sync:state", event => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Untrusted Pane window");
    return fileSync?.notice || null;
  });
  ipcMain.handle("file-sync:keep", (event, input) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Untrusted Pane window");
    void fileSync!.keep(input).catch(() => {}); return { accepted: true };
  });
  void fileSync.restore();
  for (const request of pendingOpens.splice(0)) desktopConnections.open(request);
  for (const request of pendingKeeps.splice(0)) void fileSync.keep(request).catch(() => {});
  for (const arg of process.argv) if (arg.startsWith(`${linkScheme}://`)) handleKeepLink(arg);

  // Initialize PRBE debug agent
  initPRBE(mainWindow!, serverPort);

  if (autoUpdateEnabled && process.platform === "darwin") {
    // electron-updater can't install into an unsigned mac app — use our
    // custom zip-swap updater instead (electron/macUpdater.ts).
    startMacAutoUpdater(() => mainWindow);
  } else if (autoUpdateEnabled) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on("update-available", (info) => {
      console.log(`[updater] Update available: v${info.version}`);
    });

    autoUpdater.on("update-downloaded", (info) => {
      const response = dialog.showMessageBoxSync(mainWindow!, {
        type: "info",
        title: "Update Ready",
        message: `Pane v${info.version} has been downloaded.`,
        detail: "Restart now to apply the update?",
        buttons: ["Restart", "Later"],
        defaultId: 0,
      });
      if (response === 0) {
        autoUpdater.quitAndInstall(false, true);
      }
    });

    autoUpdater.on("error", (err) => {
      // Probe Agent Error Log Trigger
      console.error("[PRBE_ERROR_2BweaS] [updater] Error:", err.message);
    });

    autoUpdater.checkForUpdates().catch((err) => {
      // Probe Agent Error Log Trigger
      console.error("[PRBE_ERROR_uzkINF] [updater] Check failed:", err.message);
    });
  }

  app.on("activate", () => {
    // macOS: re-create window when dock icon is clicked
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  app.quit();
});

app.on("will-quit", () => {
  stopKeepAwake();
  closeServerWindow();
  localSources?.close();
  void localRunners?.close();
  void fileSync?.stop();
  destroyBrowserView();
  cleanupPRBE();
  installPendingUpdateOnQuit();
  process.emit("SIGINT" as any);
});
