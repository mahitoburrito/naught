import { homedir } from "os";
import { join } from "path";

// A separately named build can run beside OpenUI without restoring or stopping
// its live local terminals. It still uses the exact same desktop and canvas.
process.env.PORT ||= "7330";
process.env.OPENUI_DATA_DIR ||= join(homedir(), ".openui-desktop-multiplayer-preview");
process.env.OPENUI_CONTROL_DIR ||= join(homedir(), ".openui-control-multiplayer-preview");
process.env.OPENUI_MULTIPLAYER_DIR ||= join(homedir(), ".openui-multiplayer-preview");
process.env.OPENUI_MULTIPLAYER_PORT ||= "7338";
process.env.OPENUI_NATIVE_SYNC_DIR ||= join(homedir(), ".openui-native-sync-multiplayer-preview");
process.env.OPENUI_CONNECTIONS_DIR ||= join(homedir(), ".openui-connections-multiplayer-preview");
process.env.OPENUI_LINK_SCHEME ||= "openui-multiplayer";
process.env.OPENUI_DISABLE_AUTO_UPDATE = "true";
try { require("./main"); }
catch (error) { console.error("OpenUI Multiplayer could not start:", error); process.exit(1); }
