import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const cwd=fileURLToPath(new URL('./workspace/',import.meta.url));
const args=['packages/cli/dist/local/agnes.mjs','--mode','acp','--profile','local-dev','--cwd',cwd];
const child=spawn(process.execPath,args,{stdio:['pipe','pipe','inherit'],windowsHide:true});
const pending=new Map();
let nextId=0;
createInterface({input:child.stdout}).on('line',line=>{
 const message=JSON.parse(line);
 const callback=pending.get(message.id);
 if(callback) callback(message);
});
function call(method,params){
 const id=++nextId;
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`${method} timed out`))},30000);
  pending.set(id,message=>{clearTimeout(timer);pending.delete(id);if(message.error)reject(new Error(`${method}: ${JSON.stringify(message.error)}`));else resolve(message.result)});
  child.stdin.write(`${JSON.stringify({jsonrpc:'2.0',id,method,params})}\n`);
 });
}
try {
 await call('initialize',{protocolVersion:1,clientCapabilities:{}});
 const make=()=>call('session/new',{cwd,mcpServers:[],_meta:{'ai.agnes.harness':{permission:'workspace-write',sessionKey:randomUUID()}}});
 const first=await make();
 const second=await make();
 assert.ok(first.sessionId&&second.sessionId);
 assert.notEqual(first.sessionId,second.sessionId);
 const ids=[first.sessionId,second.sessionId];
 await writeFile(new URL('./session-ids.json',import.meta.url),JSON.stringify(ids,null,2));
 console.log(JSON.stringify({sessionIds:ids,promptCalls:0}));
} finally {child.stdin.end()}

