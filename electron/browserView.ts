import { registerPaneBrowser, type BrowserAction } from "../server/services/paneBrowser";
import { BrowserWindow, WebContentsView, ipcMain, session, shell, powerMonitor } from "electron";
import {
  chromeUserAgentFor,
  decideWindowOpen,
  normalizeWebNavigationInput,
  safeWebNavigationUrl,
} from "./externalNavigation";

interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

// See chromeUserAgentFor: presenting as plain Chrome is what makes Google
// sign-in render at all inside the embedded pane.
const BROWSER_USER_AGENT = chromeUserAgentFor(process.platform, process.versions.chrome);

// Own cookie jar, persisted across restarts like a real browser profile.
const BROWSER_PARTITION = "persist:openui-browser";

// OAuth needs one popup, occasionally a nested account chooser. Anything past
// a few concurrent children is a popup bomb.
const MAX_CHILD_WINDOWS = 3;

let view: WebContentsView | null = null;
let host: BrowserWindow | null = null;
let lastBounds: BrowserBounds | null = null;
let currentUrl = "";
let lastRequestedUrl = "";
let openRequest = 0;
let navigationError = "";
let panelRequested = false;
let pageReady = false;
// A page that never answers must not leave the panel blank forever.
const LOAD_TIMEOUT_MS = 30_000;
// Once the document is parsed, slow images or trackers may hold the load event
// back for a long time. Show the page after a short grace instead of waiting.
const DOM_READY_GRACE_MS = 2_500;
const UNRESPONSIVE_ERROR = "This page is not responding. Try reloading it.";
let loadTimer: ReturnType<typeof setTimeout> | undefined;
let domReadyTimer: ReturnType<typeof setTimeout> | undefined;
let lastCrashReloadAt = 0;
function clearLoadTimers() {
  if (loadTimer) { clearTimeout(loadTimer); loadTimer = undefined; }
  if (domReadyTimer) { clearTimeout(domReadyTimer); domReadyTimer = undefined; }
}
function syncPageVisibility() {
  if (!view) return;
  view.setVisible(panelRequested && pageReady && !navigationError);
  // A closed dock must not keep playing sound. Covering the page with a
  // dialog for a moment does not interrupt it.
  const wc = view.webContents;
  if (!wc.isDestroyed() && wc.isAudioMuted() === panelRequested) wc.setAudioMuted(!panelRequested);
}
// What the page printed to its console, kept so an agent building a page can
// see why it broke. Cleared when a new page starts loading.
type ConsoleEntry = { level: "log" | "info" | "warning" | "error"; text: string; source?: string; line?: number; at: number };
const MAX_CONSOLE_ENTRIES = 200;
let consoleEntries: ConsoleEntry[] = [];
function noteConsole(level: ConsoleEntry["level"], text: unknown, source?: unknown, line?: unknown) {
  if (typeof text !== "string" || !text) return;
  consoleEntries.push({ level, text: text.slice(0, 600), source: typeof source === "string" && source ? source.slice(0, 300) : undefined, line: typeof line === "number" && line > 0 ? line : undefined, at: Date.now() });
  if (consoleEntries.length > MAX_CONSOLE_ENTRIES) consoleEntries.splice(0, consoleEntries.length - MAX_CONSOLE_ENTRIES);
  // The toolbar shows how many errors there are; a burst is told once.
  if (level === "error" && !consoleNotice) consoleNotice = setTimeout(() => { consoleNotice = undefined; emitState(); }, 250);
}
let consoleNotice: ReturnType<typeof setTimeout> | undefined;

// A page can be shown at a chosen screen size, such as a phone's, instead of
// the panel's own. It is drawn smaller when it would not fit.
export const SCREEN_SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 }, desktop: { width: 1440, height: 900 } } as const;
let screenSize: { width: number; height: number; name?: string } | null = null;
/** How much smaller than life the page is drawn so that it fits the panel. */
function screenScale() {
  if (!view || !screenSize) return 1;
  const bounds = view.getBounds();
  return Math.min(1, bounds.width / screenSize.width, bounds.height / screenSize.height);
}
function applyScreenSize() {
  const wc = view?.webContents;
  if (!view || !wc || wc.isDestroyed()) return;
  if (!screenSize) { wc.disableDeviceEmulation(); return; }
  const scale = screenScale();
  // Like a window dragged to that size: the page is exactly this many CSS
  // pixels, so coordinates an agent reads are the ones it clicks. (Phone
  // mode would lay a page without a viewport tag out 980 wide.)
  wc.enableDeviceEmulation({ screenPosition: "desktop", screenSize: { width: screenSize.width, height: screenSize.height }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: { width: screenSize.width, height: screenSize.height }, scale });
}
function setScreenSize(input: { preset?: string; width?: number; height?: number }) {
  if (input.preset === "fit") screenSize = null;
  else if (input.preset && input.preset in SCREEN_SIZES) screenSize = { ...SCREEN_SIZES[input.preset as keyof typeof SCREEN_SIZES], name: input.preset };
  else if (!input.preset && typeof input.width === "number" && typeof input.height === "number" && input.width >= 240 && input.width <= 3840 && input.height >= 240 && input.height <= 2160) screenSize = { width: Math.round(input.width), height: Math.round(input.height) };
  else throw new Error("Choose phone, tablet, desktop or fit, or a width of 240–3840 and a height of 240–2160.");
  applyScreenSize();
}

let browserActivity = "";
let browserOwner = "";
let browserOwnerId = "";
let controlling = false;
function browserSnapshot() {
  const wc=view?.webContents;
  return {browser:"Pane browser",locked:powerMonitor.getSystemIdleState(1)==="locked",url:currentUrl,error:navigationError,title:wc&&!wc.isDestroyed()?wc.getTitle():"",visible:!!view?.getVisible(),loading:!!wc&&!wc.isDestroyed()&&wc.isLoading(),owner:browserOwner,activity:browserActivity,viewport:screenSize ? {width:screenSize.width,height:screenSize.height}:view?.getBounds() ? {width:view.getBounds().width,height:view.getBounds().height}:null,screenSize:screenSize?.name||(screenSize?"custom":"fit"),consoleErrors:consoleEntries.filter(entry=>entry.level==="error").length};
}
async function browserDeadline<T>(action:Promise<T>):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([action,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("The browser did not respond. Keep Pane visible and try again.")),8000);})]);}
  finally{if(timer)clearTimeout(timer);}
}
async function controlBrowser(input:BrowserAction) {
  if(input.action==="status") return browserSnapshot();
  if(controlling) throw new Error("The browser is busy. Try again after the current action.");
  controlling=true;
  let completed=false;
  try {
    if(input.action==="open") {
      const target=normalizeWebNavigationInput(input.url);
      if(!target) throw new Error("Use an http or https address.");
      browserOwner=input.label||"Local control";browserOwnerId=input.sessionId||"";browserActivity="Opening page";
      const previousRequest = openRequest;
      if (!host || host.isDestroyed()) throw new Error("Pane's window is closed. Open Pane and try again.");
      // The renderer exposes the panel and supplies its bounds. It uses the same
      // native navigation path as a typed URL, including all existing guards.
      host?.webContents.send("browser:agent-open",target);
      const deadline=Date.now()+12000;
      while(Date.now()<deadline) {
        if(openRequest>previousRequest && lastRequestedUrl===target && navigationError) throw new Error(navigationError);
        if(openRequest>previousRequest && view?.getVisible() && lastRequestedUrl===target) {completed=true;emitState();return browserSnapshot();}
        await new Promise(resolve=>setTimeout(resolve,40));
      }
      throw new Error("Pane could not show the browser. Open its browser panel and try again.");
    }
    if(!view || view.webContents.isDestroyed() || !view.getVisible()) throw new Error("The Pane browser is closed or covered. Open it before continuing.");
    if(browserOwnerId && input.sessionId!==browserOwnerId) throw new Error("Another agent owns this browser. Open a page explicitly to take control.");
    // What the page logged is useful exactly when it is stuck or broken, so
    // this does not wait for loading to end.
    if(input.action==="console") {completed=true;return {...browserSnapshot(),console:consoleEntries.slice(-60),earlier:Math.max(0,consoleEntries.length-60)};}
    if(input.action==="resize") {browserOwner=input.label||browserOwner||"Local control";setScreenSize(input);completed=true;return browserSnapshot();}
    if(view.webContents.isLoading()) throw new Error("The page is still loading. Check browser status, then try again.");
    browserOwner=input.label||browserOwner||"Local control";
    browserActivity=({read:"Reading page",screenshot:"Taking screenshot",click:"Clicking",type:"Typing",scroll:"Scrolling"} as Record<string,string>)[input.action]||"";emitState();
    const wc=view.webContents;
    if(input.action==="read") {
      // Fixed isolated script: page content is returned as data, never executed
      // as agent instructions. Password values are never included.
      const page=await browserDeadline(wc.executeJavaScriptInIsolatedWorld(923,[{code:`(() => ({text:(document.body?.innerText||'').slice(0,24000),elements:Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"]')).map(el=>{const r=el.getBoundingClientRect();return {tag:el.tagName.toLowerCase(),label:(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.innerText||'').slice(0,180),href:el.tagName==='A'?el.href:undefined,type:el.getAttribute('type')||undefined,x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),visible:r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth}}).filter(el=>el.visible).slice(0,100)}))()`}]));
      completed=true;return {...browserSnapshot(),page};
    }
    if(powerMonitor.getSystemIdleState(1)==="locked") throw new Error("Your computer is locked. Unlock it to continue browser actions.");
    if(wc.debugger.isAttached()) throw new Error("The browser is being inspected. Close its debugger before agent control.");
    wc.debugger.attach("1.3");
    const debug=(method:string,args:Record<string,unknown>)=>browserDeadline(wc.debugger.sendCommand(method,args));
    try {
      if(input.action==="screenshot") {const shot=await browserDeadline(wc.debugger.sendCommand("Page.captureScreenshot",{format:"png",captureBeyondViewport:false}));completed=true;return {...browserSnapshot(),png:shot.data};}
      if(input.action==="click") {
        const bounds=view.getBounds(), zoom=wc.getZoomFactor();
        const x=input.x!,y=input.y!;
        // At a chosen screen size the page is that size, whatever the panel is.
        if(screenSize ? x>=screenSize.width||y>=screenSize.height : x>=bounds.width/zoom||y>=bounds.height/zoom) throw new Error("That point is outside the visible page.");
        // The agent names a point on the page; the mouse acts on the panel,
        // where a page drawn smaller has that point closer to the corner.
        const scale=screenScale(), px=x*scale, py=y*scale;
        await debug("Input.dispatchMouseEvent",{type:"mouseMoved",x:px,y:py,button:"none"});
        await debug("Input.dispatchMouseEvent",{type:"mousePressed",x:px,y:py,button:"left",clickCount:1});
        await debug("Input.dispatchMouseEvent",{type:"mouseReleased",x:px,y:py,button:"left",clickCount:1});
      }
      if(input.action==="type") await debug("Input.insertText",{text:input.text!});
      if(input.action==="scroll") await debug("Input.dispatchMouseEvent",{type:"mouseWheel",x:100,y:100,deltaY:input.deltaY!,deltaX:0});
    } finally {if(!wc.isDestroyed()&&wc.debugger.isAttached())wc.debugger.detach();}
    completed=true;return browserSnapshot();
  } finally {
    controlling=false;
    browserActivity=completed ? ({open:"Page opened",read:"Read page",screenshot:"Screenshot taken",click:"Clicked",type:"Typed",scroll:"Scrolled",console:"Read console",resize:"Screen size changed"} as Record<string,string>)[input.action] || browserActivity : "Action stopped";
    emitState();
  }
}

const childWindows = new Set<BrowserWindow>();

const CHANNELS = [
  "browser:open",
  "browser:setBounds",
  "browser:navigate",
  "browser:reload",
  "browser:stop",
  "browser:back",
  "browser:forward",
  "browser:hide",
  "browser:close",
  "browser:openExternal",
  "browser:setScreenSize",
];

function ensureBrowserSession(): Electron.Session {
  const ses = session.fromPartition(BROWSER_PARTITION);
  // Session-level UA covers every webContents in the partition, service
  // workers included. Child windows re-pin it in registerChildWindow to cover
  // the Electron versions where popups fall back to the default UA.
  if (ses.getUserAgent() !== BROWSER_USER_AGENT) ses.setUserAgent(BROWSER_USER_AGENT);
  // Electron's no-handler default is allow-everything; a pane that looks like
  // Chrome must not silently grant camera/mic/location.
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === "fullscreen" || permission === "clipboard-sanitized-write");
  });
  // A file the page asked for and did not get (a 404 image, a script that
  // would not load) is the usual reason a page looks wrong. Chrome shows these
  // in its console; they are added to ours. Only this panel's page counts.
  const ours = (details: { webContentsId?: number }) => !!view && !view.webContents.isDestroyed() && details.webContentsId === view.webContents.id;
  ses.webRequest.onCompleted(details => {
    if (ours(details) && details.statusCode >= 400 && details.resourceType !== "mainFrame") noteConsole("error", `Failed to load ${details.url} (${details.statusCode})`);
  });
  ses.webRequest.onErrorOccurred(details => {
    if (ours(details) && details.error !== "net::ERR_ABORTED" && details.resourceType !== "mainFrame") noteConsole("error", `Failed to load ${details.url} (${details.error})`);
  });
  return ses;
}

function popupWindowOptions(): Electron.BrowserWindowConstructorOptions {
  return {
    width: 560,
    height: 700,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: BROWSER_PARTITION,
    },
  };
}

// The initial about:blank document of a scripted popup must be allowed to
// exist; every real destination in the pane and its popups goes through the
// same URL boundary.
const preventUnsafeNavigation = (event: { preventDefault(): void }, url: string) => {
  if (url === "about:blank") return;
  if (!safeWebNavigationUrl(url)) event.preventDefault();
};

function attachNavigationGuards(wc: Electron.WebContents) {
  wc.on("will-navigate", preventUnsafeNavigation);
  wc.on("will-redirect", preventUnsafeNavigation);
}

function setHostTitle(child: BrowserWindow, url: string) {
  try {
    child.setTitle(new URL(url).host || "about:blank");
  } catch {
    // Keep the last title on unparseable URLs.
  }
}

function registerChildWindow(child: BrowserWindow, initialUrl: string) {
  childWindows.add(child);
  child.on("closed", () => {
    childWindows.delete(child);
  });
  child.webContents.setUserAgent(BROWSER_USER_AGENT);
  attachNavigationGuards(child.webContents);
  // With no URL bar, the titlebar is the popup's only origin cue — stamp the
  // navigated host and refuse page-controlled overwrites so a page can't
  // relabel itself "Sign in – Google".
  child.on("page-title-updated", (event) => event.preventDefault());
  setHostTitle(child, initialUrl);
  child.webContents.on("did-navigate", (_event, navUrl) => setHostTitle(child, navUrl));
  child.webContents.setWindowOpenHandler(({ url: childUrl, disposition: childDisposition }) => {
    const decision = decideWindowOpen(childUrl, childDisposition);
    if (decision.action === "popup" && childWindows.size < MAX_CHILD_WINDOWS) {
      return { action: "allow", overrideBrowserWindowOptions: popupWindowOptions() };
    }
    if (decision.action === "navigate") {
      // A plain link inside an auth popup must not navigate the handshake
      // away — hand it to the system browser instead.
      void shell.openExternal(decision.url).catch(() => undefined);
    }
    return { action: "deny" };
  });
  child.webContents.on("did-create-window", (grandchild, details) => {
    registerChildWindow(grandchild, details.url);
  });
}

function emitState() {
  if (!host || host.isDestroyed() || !view || view.webContents.isDestroyed()) return;
  const wc = view.webContents;
  host.webContents.send("browser:state", {
    ...browserSnapshot(),
    url: currentUrl || safeWebNavigationUrl(wc.getURL()) || "",
    error: navigationError,
    title: wc.getTitle(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    loading: wc.isLoading(),
  });
}

function ensureView(): WebContentsView {
  if (view && !view.webContents.isDestroyed()) return view;
  if (view && host && !host.isDestroyed()) host.contentView.removeChildView(view);

  ensureBrowserSession();
  view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: BROWSER_PARTITION,
    },
  });
  // Never expose Chromium's white, empty document above the dark loading panel.
  view.setBackgroundColor("#090b0f");
  view.setVisible(false);
  if (host) host.contentView.addChildView(view);
  const wc = view.webContents;
  // Electron 35+ passes one event object; older versions pass the fields in order.
  wc.on("console-message", (event: any, oldLevel?: number, oldMessage?: string, oldLine?: number, oldSource?: string) => {
    const level = typeof event?.level === "string" ? event.level : ["log", "info", "warning", "error"][oldLevel ?? 1];
    noteConsole(level === "error" ? "error" : level === "warning" ? "warning" : level === "info" ? "info" : "log", event?.message ?? oldMessage, event?.sourceId ?? oldSource, event?.lineNumber ?? oldLine);
  });
  wc.on("did-start-navigation", (_event, url, inPlace, mainFrame) => {
    if (!mainFrame) return;
    if (!inPlace) {
      consoleEntries = [];
      pageReady = false;
      clearLoadTimers();
      loadTimer = setTimeout(() => {
        loadTimer = undefined;
        if (wc.isDestroyed() || pageReady || navigationError) return;
        wc.stop();
        navigationError = "This page took too long to respond.";
        syncPageVisibility();
        emitState();
      }, LOAD_TIMEOUT_MS);
    }
    currentUrl = safeWebNavigationUrl(url) || currentUrl;
    navigationError = "";
    syncPageVisibility();
    emitState();
  });
  // A server redirect changes the address being loaded. Without this, a
  // failure at the redirect target looks like a stale event and is dropped,
  // which leaves the panel blank with no error.
  wc.on("did-redirect-navigation", (details) => {
    if (!details.isMainFrame) return;
    currentUrl = safeWebNavigationUrl(details.url) || currentUrl;
  });
  wc.on("did-fail-load", (_event, code, description, url, mainFrame) => {
    if (code !== -3) noteConsole("error", `Could not load ${url}: ${description || `error ${code}`}`);
    if (!mainFrame || code === -3) return; // A newer navigation cancelled this one.
    if (safeWebNavigationUrl(url) !== currentUrl) return; // A superseded page failed late.
    currentUrl = safeWebNavigationUrl(url) || currentUrl;
    navigationError = description || "Page could not load";
    pageReady = false;
    clearLoadTimers();
    syncPageVisibility();
    emitState();
  });
  wc.on("render-process-gone", (_event, details) => {
    // A page closed on purpose (the dock being torn down) is not a crash.
    if (details?.reason === "clean-exit") return;
    pageReady = false;
    clearLoadTimers();
    // Recover once on its own; a page that keeps crashing gets the error.
    if (Date.now() - lastCrashReloadAt > 30_000 && safeWebNavigationUrl(currentUrl)) {
      lastCrashReloadAt = Date.now();
      navigationError = "";
      syncPageVisibility();
      emitState();
      void wc.loadURL(currentUrl).catch(() => undefined);
      return;
    }
    navigationError = "This page stopped responding. Try reloading it.";
    syncPageVisibility();
    emitState();
  });
  wc.on("unresponsive", () => {
    if (navigationError) return;
    navigationError = UNRESPONSIVE_ERROR;
    syncPageVisibility();
    emitState();
  });
  wc.on("responsive", () => {
    if (navigationError !== UNRESPONSIVE_ERROR) return;
    navigationError = "";
    syncPageVisibility();
    emitState();
  });
  // A page that asks "Leave site?" would cancel the navigation after the
  // panel was already blanked for it. The dock has no prompt to show, so the
  // person's navigation wins.
  wc.on("will-prevent-unload", (event) => event.preventDefault());
  // A new page starts at the panel's size again; put the chosen size back.
  wc.on("did-navigate", () => { if (screenSize) applyScreenSize(); });
  wc.on("dom-ready", () => {
    if (screenSize) applyScreenSize();
    if (pageReady || navigationError || safeWebNavigationUrl(wc.getURL()) !== currentUrl) return;
    if (domReadyTimer) clearTimeout(domReadyTimer);
    domReadyTimer = setTimeout(() => {
      domReadyTimer = undefined;
      if (wc.isDestroyed() || pageReady || navigationError || safeWebNavigationUrl(wc.getURL()) !== currentUrl) return;
      pageReady = true;
      if (loadTimer) { clearTimeout(loadTimer); loadTimer = undefined; }
      syncPageVisibility();
      emitState();
    }, DOM_READY_GRACE_MS);
  });
  wc.on("did-navigate", (_event, url) => {
    currentUrl = safeWebNavigationUrl(url) || "";
    navigationError = "";
    emitState();
  });
  wc.on("did-navigate-in-page", (_event, url, mainFrame) => { if (mainFrame) currentUrl = safeWebNavigationUrl(url) || currentUrl; emitState(); });
  wc.on("did-finish-load", () => {
    pageReady = !navigationError && safeWebNavigationUrl(wc.getURL()) === currentUrl;
    if (pageReady) clearLoadTimers();
    syncPageVisibility();
    emitState();
  });
  wc.on("did-start-loading", emitState);
  wc.on("did-stop-loading", () => {
    // A navigation can start and never commit: a mailto: or app link, a
    // download, an empty 204 answer. Chromium reports those as "aborted",
    // which is ignored above, so nothing else would bring the page back.
    if (!pageReady && !navigationError && !wc.isLoading()) {
      const committed = safeWebNavigationUrl(wc.getURL());
      clearLoadTimers();
      if (committed) { currentUrl = committed; pageReady = true; }
      else if (currentUrl) navigationError = "This address did not open a page. It may have started a download or opened another app.";
      syncPageVisibility();
    }
    emitState();
  });
  wc.on("page-title-updated", emitState);
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key !== "Escape" || input.isAutoRepeat) return;
    event.preventDefault();
    panelRequested = false;
    syncPageVisibility();
    host?.webContents.send("browser:close-requested");
    host?.webContents.focus();
  });
  attachNavigationGuards(wc);
  wc.setWindowOpenHandler(({ url, disposition }) => {
    const decision = decideWindowOpen(url, disposition);
    if (decision.action === "popup" && childWindows.size < MAX_CHILD_WINDOWS) {
      // OAuth popups must become REAL windows or the window.opener handshake
      // sign-in flows depend on is severed.
      return { action: "allow", overrideBrowserWindowOptions: popupWindowOptions() };
    }
    if (decision.action === "navigate") {
      // Plain target=_blank links stay in the single-pane browser.
      // A failed load is reported in the panel by did-fail-load. It must not
      // also pop the system browser open, which it did for any rejection,
      // including a newer click that merely replaced this one.
      currentUrl = decision.url;
      void wc.loadURL(decision.url).catch(() => undefined);
    }
    return { action: "deny" };
  });
  wc.on("did-create-window", (child, details) => {
    registerChildWindow(child, details.url);
  });

  return view;
}

function applyBounds() {
  if (!view || !lastBounds) return;
  // The renderer measures in CSS pixels, but setBounds takes DIPs. These
  // diverge whenever the window is zoomed (Cmd +/- via the default View
  // menu), leaving the native view offset and clipped at the window edge.
  const zoom = host && !host.isDestroyed() ? host.webContents.getZoomFactor() : 1;
  view.setBounds({
    x: Math.max(0, Math.round(lastBounds.x * zoom)),
    y: Math.max(0, Math.round(lastBounds.y * zoom)),
    width: Math.max(1, Math.round(lastBounds.width * zoom)),
    height: Math.max(1, Math.round(lastBounds.height * zoom)),
  });
  // A chosen screen size is redrawn to fit the panel's new size.
  if (screenSize) applyScreenSize();
}

function removeExistingHandlers() {
  for (const channel of CHANNELS) {
    ipcMain.removeHandler(channel);
  }
}

const validBounds = (bounds: unknown): bounds is BrowserBounds => {
  const value = bounds as BrowserBounds | null;
  return !!value && [value.x, value.y, value.width, value.height].every(Number.isFinite) && value.width >= 0 && value.height >= 0;
};

export function registerBrowserViewIpc(window: BrowserWindow) {
  host = window;
  registerPaneBrowser(controlBrowser);
  removeExistingHandlers();

  // The native page paints above Pane's own interface. When that interface
  // reloads or crashes, nothing is left to hide the page, so hide it here.
  const hideForHost = () => { panelRequested = false; syncPageVisibility(); };
  window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) hideForHost(); });
  window.webContents.on("render-process-gone", hideForHost);

  ipcMain.handle("browser:open", async (_event, url: unknown, bounds?: unknown) => {
    const target = normalizeWebNavigationInput(url);
    if (!target) return { ok: false, error: "Use an http or https address." };
    openRequest++;
    lastRequestedUrl = target;
    const browserView = ensureView();
    panelRequested = true;
    // Bounds sent with the request are current; a page that is already loaded
    // would otherwise appear for a frame or two at the previous size.
    if (validBounds(bounds)) lastBounds = bounds;
    applyBounds();
    if (navigationError || target !== currentUrl || (!browserView.webContents.isLoading() && browserView.webContents.getURL() !== target)) {
      pageReady = false;
      currentUrl = target;
      navigationError = "";
      syncPageVisibility();
      await browserView.webContents.loadURL(target).catch(() => undefined);
    }
    syncPageVisibility();
    emitState();
    return { ok: !navigationError, error: navigationError };
  });

  ipcMain.handle("browser:setBounds", (_event, bounds: BrowserBounds) => {
    if (!validBounds(bounds)) return { ok: false };
    lastBounds = bounds;
    applyBounds();
    return { ok: true };
  });

  ipcMain.handle("browser:navigate", async (_event, url: unknown) => {
    const target = normalizeWebNavigationInput(url);
    if (!target) return { ok: false };
    openRequest++;
    lastRequestedUrl = target;
    const browserView = ensureView();
    panelRequested = true;
    pageReady = false;
    currentUrl = target;
    navigationError = "";
    syncPageVisibility();
    await browserView.webContents.loadURL(target).catch(() => undefined);
    emitState();
    return { ok: true };
  });

  ipcMain.handle("browser:setScreenSize", (_event, preset: unknown) => {
    if (typeof preset !== "string" || !(preset === "fit" || preset in SCREEN_SIZES)) return { ok: false };
    setScreenSize({ preset });
    emitState();
    return { ok: true };
  });

  ipcMain.handle("browser:reload", () => {
    navigationError = "";
    panelRequested = true;
    pageReady = false;
    syncPageVisibility();
    view?.webContents.reload();
    return { ok: true };
  });

  ipcMain.handle("browser:stop", () => {
    const wc = view?.webContents;
    if (wc && !wc.isDestroyed() && wc.isLoading()) wc.stop();
    return { ok: true };
  });

  ipcMain.handle("browser:back", () => {
    if (view?.webContents.navigationHistory.canGoBack()) {
      navigationError = "";
      panelRequested = true;
      view.webContents.navigationHistory.goBack();
    }
    return { ok: true };
  });

  ipcMain.handle("browser:forward", () => {
    if (view?.webContents.navigationHistory.canGoForward()) {
      navigationError = "";
      panelRequested = true;
      view.webContents.navigationHistory.goForward();
    }
    return { ok: true };
  });

  ipcMain.handle("browser:hide", () => {
    panelRequested = false;
    syncPageVisibility();
    // Keys must not keep going to a page nobody can see.
    if (view && !view.webContents.isDestroyed() && view.webContents.isFocused() && host && !host.isDestroyed()) host.webContents.focus();
    return { ok: true };
  });

  ipcMain.handle("browser:close", () => {
    destroyBrowserView();
    return { ok: true };
  });

  ipcMain.handle("browser:openExternal", async (_event, url: unknown) => {
    const target = normalizeWebNavigationInput(url);
    if (!target) return { ok: false };
    try { await shell.openExternal(target); } catch { return { ok: false }; }
    return { ok: true };
  });
}

export function destroyBrowserView() {
  // An orphaned OAuth popup whose opener is gone can never finish its
  // handshake — and on Windows/Linux a surviving child keeps the app alive
  // after the last real window closes.
  for (const child of childWindows) {
    try {
      child.close();
    } catch {
      // Already closed.
    }
  }
  childWindows.clear();
  if (view && host && !host.isDestroyed()) {
    try {
      host.contentView.removeChildView(view);
      view.webContents.close();
    } catch {
      // Window is already tearing down.
    }
  }
  clearLoadTimers();
  view = null;
  lastBounds = null;
  currentUrl = "";
  lastRequestedUrl = "";
  navigationError = "";
  panelRequested = false;
  pageReady = false;
  // An agent's claim on the browser ends with the page it was driving.
  browserOwner = "";
  browserOwnerId = "";
  browserActivity = "";
  lastCrashReloadAt = 0;
}
