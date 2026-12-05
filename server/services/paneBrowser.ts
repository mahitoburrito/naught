export type BrowserAction = {action:"status"|"open"|"read"|"screenshot"|"click"|"type"|"scroll"|"console"|"resize";url?:string;text?:string;x?:number;y?:number;deltaY?:number;preset?:string;width?:number;height?:number;sessionId?:string;label?:string};
let controller:((input:BrowserAction)=>Promise<unknown>)|undefined;
export function registerPaneBrowser(value:(input:BrowserAction)=>Promise<unknown>) {controller=value;}
export function validateBrowserAction(raw:unknown):BrowserAction {
  const data=raw as BrowserAction;
  if(!data || !["status","open","read","screenshot","click","type","scroll","console","resize"].includes(data.action)) throw new Error("Choose a supported browser action.");
  if(data.action==="open") {
    if(typeof data.url!=="string" || data.url.length>8192) throw new Error("Use an http or https address.");
    const url=new URL(data.url);
    if(!["http:","https:"].includes(url.protocol)||url.username||url.password) throw new Error("Use an http or https address without credentials.");
  }
  if(data.action==="click" && (![data.x,data.y].every(n=>typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<20000))) throw new Error("Choose a point inside the visible page.");
  if(data.action==="type" && (typeof data.text!=="string"||data.text.length>12000)) throw new Error("Keep typed text under 12,000 characters.");
  if(data.action==="scroll" && (typeof data.deltaY!=="number"||!Number.isFinite(data.deltaY)||Math.abs(data.deltaY)>10000)) throw new Error("Use a scroll distance up to 10,000 pixels.");
  if(data.action==="resize") {
    const sized=[data.width,data.height].every(n=>typeof n==="number"&&Number.isFinite(n));
    if(data.preset!==undefined ? !["phone","tablet","desktop","fit"].includes(data.preset) : !sized||data.width!<240||data.width!>3840||data.height!<240||data.height!>2160) throw new Error("Choose phone, tablet, desktop or fit, or a width of 240–3840 and a height of 240–2160.");
  }
  return {action:data.action,url:data.url,text:data.text,x:data.x,y:data.y,deltaY:data.deltaY,...(data.action==="resize"?{preset:data.preset,width:data.width,height:data.height}:{}),sessionId:typeof data.sessionId==="string"?data.sessionId.slice(0,160):undefined};
}
export async function runPaneBrowser(input:BrowserAction) {
  if(!controller) throw new Error("Open Pane on this computer to use its browser.");
  return controller(input);
}
