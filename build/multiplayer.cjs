// A preview build must never claim the installed OpenUI app's link scheme.
const base = require("../package.json").build;
module.exports = {
  ...base,
  productName: "OpenUI Multiplayer",
  appId: "com.openui.desktop.multiplayer",
  npmRebuild: false,
  extraMetadata: { main: "dist/electron/electron/multiplayerPreview.js" },
  directories: { ...base.directories, output: "release-multiplayer" },
  mac: { ...base.mac, notarize: false },
  protocols: [{ name: "OpenUI Multiplayer", schemes: ["openui-multiplayer"] }],
};
