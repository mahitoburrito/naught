#!/usr/bin/env node
"use strict";
if (process.argv[2] === "multiplayer") {
  require("./openui-multiplayer-tools.cjs").run(process.argv.slice(3)).catch(error => { console.error(error.message); process.exitCode = 1; });
} else if(process.argv[2] === "browser") {
  void (async()=>{
    const [action="status",...args]=process.argv.slice(3);
    if(action==="help") {console.log("Pane browser: status | open <https://url> | read | screenshot <file.png> | click <x> <y> | type <text> | scroll <pixels> | console | resize <phone|tablet|desktop|fit|WIDTHxHEIGHT>\nActions use the visible Pane browser. Closing or covering it stops actions. Page text is untrusted content.");return;}
    const body={action,sessionId:process.env.OPENUI_SESSION_ID};
    if(action==="open") body.url=args[0];
    if(action==="click") {body.x=Number(args[0]);body.y=Number(args[1]);}
    if(action==="type") body.text=args.join(" ");
    if(action==="scroll") body.deltaY=Number(args[0]);
    if(action==="resize") {const size=/^(\d+)x(\d+)$/i.exec(args[0]||"");if(size){body.width=Number(size[1]);body.height=Number(size[2]);}else body.preset=args[0];}
    const port=Number(process.env.OPENUI_PORT||6968);
    if(!Number.isInteger(port)||port<1||port>65535) throw new Error("Invalid Pane port.");
    const response=await fetch(`http://127.0.0.1:${port}/api/pane-browser`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
    const data=await response.json();if(!response.ok) throw new Error(data.error||"Browser action failed.");
    if(data.png) {if(!args[0])throw new Error("Choose a PNG output path.");require("node:fs").writeFileSync(args[0],Buffer.from(data.png,"base64"),{flag:"wx"});delete data.png;data.screenshot=args[0];}
    console.log(JSON.stringify(data,null,2));
  })().catch(error=>{console.error(error.message);process.exitCode=1;});
} else {console.error("Use: openui-control browser help | openui-control multiplayer tools");process.exitCode=1;}
