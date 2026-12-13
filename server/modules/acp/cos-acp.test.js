import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { AcpClient } from './acp-client.js';

const executable = fileURLToPath(new URL('../../../integrations/cos-acp/cos-acp.mjs', import.meta.url));
test('CoS ACP v1: discovery, workspace binding, streaming, stop and resume', {timeout:30000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'cos-acp-'));
  const projectId = randomUUID();
  const config = join(dir,'config.json');
  const state = new Map(), inputs = [], sends = [];
  let stops=0;
  const push=(s,kind,extra={})=>{
    const seq=s.events.length+1;
    s.events.push({seq,position:seq,kind,turnId:s.turnId,...extra});
  };
  const server=createServer(async(req,res)=>{
    const json=(status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
    const url=new URL(req.url,'http://localhost');
    const body=req.method==='POST' ? JSON.parse(await Array.fromAsync(req).then(b=>Buffer.concat(b).toString())) : null;
    if(req.headers.authorization!=='Bearer fixture-token') return json(401,{error:'unauthorized'});
    if(url.pathname==='/v1/health') return json(200,{actions:{enabled:true}});
    if(url.pathname==='/v1/models') return json(200,{state:'ready',models:[{id:'test',label:'Test model',efforts:['high','low']}]});
    if(url.pathname==='/v1/inputs' && req.method==='GET') return json(200,{inputs});
    if(url.pathname==='/v1/inputs' && req.method==='POST'){
      sends.push(body);
      const id=body.sessionId ?? body.id;
      if(!body.sessionId && body.projectId!==projectId) return json(404,{error:'project_not_found'});
      const s=state.get(id) ?? {events:[],projectId,active:false};
      s.active=true;s.turnId=randomUUID();s.reads=0;s.waitForStop=body.text==='cancel me';
      state.set(id,s);
      const input={id:body.id,sessionId:id,delivery:'sent',messageId:randomUUID()};
      inputs.push(input);
      push(s,'user_message',{inputId:body.id,messageId:input.messageId,message:{text:body.text}});
      push(s,'turn_start');
      push(s,'assistant_message',{messageId:s.turnId,message:{text:'Hello'},final:false});
      return json(202,{input});
    }
    const match=/^\/v1\/sessions\/([^/]+)(\/events|\/stop)?$/.exec(url.pathname);
    if(match){
      const s=state.get(match[1]);
      if(!s) return json(404,{error:'session_not_found'});
      if(match[2]==='/stop'){
        if(body.turnId!==s.turnId || !s.active) return json(409,{error:'turn_not_running'});
        stops++;s.active=false;push(s,'turn_end',{outcome:'stopped'});return json(202,{live:{stopPending:true}});
      }
      if(match[2]==='/events'){
        if(s.active && !s.waitForStop && ++s.reads===2){
          const first=s.events.find(e=>e.kind==='assistant_message' && e.turnId===s.turnId);
          push(s,'assistant_message',{position:first.position,messageId:s.turnId,message:{text:'Hello world'},final:true});
          push(s,'tool_call',{tool:{callId:randomUUID(),name:'read_file',outcome:'ok',args:{text:'{}'},result:{text:'contents'}}});
          push(s,'turn_end',{outcome:'completed'});s.active=false;
        }
        const from=Number(url.searchParams.get('from') ?? 0);
        const events=s.events.filter(e=>e.seq>=from).slice(0,100);
        return json(200,{events,nextFrom:events.length?events.at(-1).seq+1:from,total:s.events.length});
      }
      return json(200,{session:{projectId,activeTurnId:s.active?s.turnId:null},live:{activeTurnId:s.active?s.turnId:null}});
    }
    return json(404,{error:'unknown_route'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  await mkdir(join(dir,'control-api'));
  await writeFile(join(dir,'control-api','endpoint.json'),JSON.stringify({protocol:1,port:server.address().port}));
  await writeFile(join(dir,'control-api','token'),'fixture-token');
  await writeFile(config,JSON.stringify({projects:{'/workspace/test':projectId}}));
  const updates=[];
  let client;
  let cancelling=false;
  const create=()=>new AcpClient({command:process.execPath,args:[executable,'--data-dir',dir,'--config',config],cwd:dir,onUpdate:event=>{
    updates.push(event.update);
    if(cancelling && event.update.sessionUpdate==='agent_message_chunk'){cancelling=false;client.cancel(event.sessionId);}
  }});
  client=create();t.after(()=>client.close());
  assert.equal((await client.initialize()).agentCapabilities.loadSession,true);
  await assert.rejects(client.newSession('/workspace/other'),/No CoS project mapping/);
  const opened=await client.newSession('/workspace/test');
  const modelId=opened.models.availableModels.find(m=>m.name==='Test model / high').modelId;
  await client.setModel(opened.sessionId,modelId);
  assert.deepEqual(await client.prompt(opened.sessionId,'hello'),{stopReason:'end_turn'});
  assert.equal(sends[0].model,'test');assert.equal(sends[0].reasoningEffort,'high');
  assert.equal(sends[0].projectId,projectId);
  assert.equal(updates.filter(e=>e.sessionUpdate==='agent_message_chunk').map(e=>e.content.text).join(''),'Hello world');
  assert.ok(updates.some(e=>e.sessionUpdate==='tool_call_update' && e.status==='completed'));
  cancelling=true;
  assert.deepEqual(await client.prompt(opened.sessionId,'cancel me'),{stopReason:'cancelled'});
  assert.equal(stops,1);assert.equal(sends[1].sessionId,opened.sessionId);
  client.close();updates.length=0;client=create();
  await client.initialize();
  const restored=await client.loadSession(opened.sessionId,'/workspace/test');
  assert.equal(restored.models.currentModelId,modelId);
  assert.ok(updates.some(e=>e.sessionUpdate==='user_message_chunk'));
  assert.equal(sends.length,2,'resumption must not send another prompt');
});
