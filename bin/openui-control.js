#!/usr/bin/env node
"use strict";
if (process.argv[2] !== "multiplayer") { console.error("Use: openui-control multiplayer tools"); process.exit(1); }
require("./openui-multiplayer-tools.cjs").run(process.argv.slice(3)).catch(error => { console.error(error.message); process.exitCode = 1; });
