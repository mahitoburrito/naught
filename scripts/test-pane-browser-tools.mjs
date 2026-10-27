import test from 'node:test';import assert from 'node:assert/strict';
import {validateBrowserAction} from '../dist/electron/server/services/paneBrowser.js';
import tools from '../bin/pane-browser-mcp.cjs';
test('browser accepts only supported, bounded input',()=>{
 for(const data of [{action:'eval',text:'1'},{action:'open',url:'file:///etc/passwd'},{action:'open',url:'https://user:pass@example.com'},{action:'click',x:-1,y:4},{action:'scroll',deltaY:Infinity},{action:'type',text:'x'.repeat(12001)}])assert.throws(()=>validateBrowserAction(data));
 assert.equal(validateBrowserAction({action:'click',x:20,y:50}).x,20);
});
test('MCP lists its local tool and returns screenshots as images, failures as tool errors',async()=>{
 assert.equal((await tools.handle({method:'tools/list'})).tools[0].name,'pane_browser');
 const before=global.fetch;let request;
 global.fetch=async(url,options)=>{request=JSON.parse(options.body);return {ok:true,json:async()=>({url:'https://example.com',png:'dGVzdA=='})}};
 try {const result=await tools.handle({method:'tools/call',params:{name:'pane_browser',arguments:{action:'screenshot'}}});assert.equal(request.action,'screenshot');assert.equal(result.content[1].type,'image');assert.ok(!result.content[0].text.includes('png'));
 global.fetch=async()=>({ok:false,json:async()=>({error:'Panel closed'})});assert.equal((await tools.handle({method:'tools/call',params:{name:'pane_browser',arguments:{action:'click',x:1,y:2}}})).isError,true);
 }finally{global.fetch=before;}
});
