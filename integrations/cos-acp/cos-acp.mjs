#!/usr/bin/env node
// ACP v1 over stdio, using the documented CoS local control API.
// Run as the same OS user as CoS; never expose its bearer token or port.
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const { values: opts } = parseArgs({ options: {
  config: { type: 'string', default: path.join(homedir(), '.config/cos-acp/config.json') },
  'data-dir': { type: 'string' }, 'list-projects': { type: 'boolean' }
}});
const dataDir = opts['data-dir'] ?? path.join(process.platform === 'darwin'
  ? path.join(homedir(), 'Library/Application Support')
  : process.platform === 'win32' ? process.env.APPDATA
  : process.env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), 'chat-on-steroids');
const stateDir = path.join(path.dirname(path.resolve(opts.config)), 'sessions');
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
class ApiError extends Error {
  constructor(status, code) { super('CoS API: ' + code); this.status = status; this.code = code; }
}
async function api(route, body) {
  const endpoint = await readJson(path.join(dataDir, 'control-api/endpoint.json'));
  const token = (await readFile(path.join(dataDir, 'control-api/token'), 'utf8')).trim();
  if (endpoint.protocol !== 1 || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535 || !/^[A-Za-z0-9_-]{1,256}$/.test(token)) throw new Error('Invalid CoS control API credentials');
  const response = await fetch('http://127.0.0.1:' + endpoint.port + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + token, ...(body === undefined ? {} : {'content-type':'application/json'}) },
    body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000)
  });
  const value = await response.json();
  if (!response.ok) throw new ApiError(response.status, /^[a-z_]{1,80}$/.test(value.error ?? '') ? value.error : 'http_' + response.status);
  return value;
}
const sessionRoute = id => '/v1/sessions/' + id;
async function pages(id, from, onEvent) {
  for (let i = 0; i < 10000; i++) {
    const page = await api(sessionRoute(id) + '/events?from=' + from + '&limit=100');
    if (!Array.isArray(page.events) || !Number.isInteger(page.nextFrom) || page.nextFrom < from) throw new Error('Invalid event page');
    for (const event of page.events) if (event.seq >= from) await onEvent(event);
    if (page.nextFrom === from || page.events.length < 100) return page.nextFrom;
    from = page.nextFrom;
  }
  throw new Error('CoS event history exceeds adapter limit');
}
if (opts['list-projects']) {
  let cursor;
  const seen = new Set();
  do {
    const page = await api('/v1/sessions?limit=50' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    for (const s of page.sessions) if (s.projectId && !seen.has(s.projectId)) {
      seen.add(s.projectId);
      console.log(JSON.stringify({ projectId: s.projectId, exampleChat: s.title }));
    }
    cursor = page.nextCursor;
  } while (cursor);
  process.exit(0);
}

const sessions = new Map();
let initialized = false;
let choices = [];
const emit = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...value}) + '\n');
const update = (sessionId, value) => emit({method:'session/update',params:{sessionId,update:value}});
const chunk = (id, kind, text) => {
  if (text) update(id, {sessionUpdate:kind,content:{type:'text',text}});
};
const stateFile = id => {
  if (!uuid.test(id ?? '')) throw new Error('Invalid ACP session ID');
  return path.join(stateDir, id + '.json');
};
async function save(s) {
  await mkdir(stateDir, { recursive:true, mode:0o700 });
  const file = stateFile(s.id);
  const temp = file + '.' + randomUUID();
  const { id, cwd, projectId, choice, started, pending } = s;
  await writeFile(temp, JSON.stringify({id,cwd,projectId,choice,started,pending}), {mode:0o600,flag:'wx'});
  await rename(temp,file);
}
async function projectFor(cwd) {
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) throw new Error('ACP requires an absolute workspace path');
  const config = await readJson(opts.config);
  const normalized = path.posix.normalize(cwd);
  const project = Object.hasOwn(config.projects ?? {}, normalized) ? config.projects[normalized] : null;
  if (!uuid.test(project ?? '')) throw new Error('No CoS project mapping for this ACP workspace; edit the adapter config');
  return { cwd:normalized, projectId:project };
}
async function catalog() {
  const result = await api('/v1/models');
  choices = result.state === 'ready' ? result.models.flatMap(m => m.efforts.map(e => ({
    modelId: JSON.stringify([m.id,e]), name: m.label + ' / ' + e, model:m.id, effort:e
  }))) : [];
}
function models(s) {
  const availableModels = [{modelId:'default',name:'ChatGPT current selection'}, ...choices.map(({modelId,name}) => ({modelId,name}))];
  return {models:{currentModelId:availableModels.some(m=>m.modelId===s.choice) ? s.choice : 'default',availableModels}};
}
function getSession(id) {
  const s = sessions.get(id);
  if (!s) throw new Error('Unknown ACP session');
  return s;
}
function render(s, event, seen, tools, replay = false) {
  if (event.unreadable) return;
  if (event.kind === 'user_message' && replay) {
    chunk(s.id,'user_message_chunk',event.message?.text);
  } else if (event.kind === 'assistant_message') {
    const key = event.messageId ?? String(event.position);
    const previous = seen.get(key) ?? '';
    const next = event.message?.text ?? '';
    if (next.startsWith(previous)) chunk(s.id,'agent_message_chunk',next.slice(previous.length));
    else if (event.final) chunk(s.id,'agent_message_chunk','\n[CoS revised its response]\n' + next);
    else return;
    seen.set(key,next);
    if (event.final && event.message?.truncated) chunk(s.id,'agent_message_chunk','\n[CoS API truncated this message; see CoS for the full text.]');
  } else if (event.kind === 'tool_call' && event.tool) {
    const t = event.tool;
    const toolCallId = t.callId;
    if (!toolCallId) return;
    const title = t.summary?.title || t.name || 'CoS tool';
    const outcome = String(t.outcome).toLowerCase();
    const status = ['running','pending','in_progress'].includes(outcome) ? 'in_progress'
      : ['ok','success','completed','succeeded','allowed'].includes(outcome) ? 'completed' : 'failed';
    const content = t.result?.text ? [{type:'content',content:{type:'text',text:t.result.text + (t.result.truncated ? '\n[truncated]' : '')}}] : [];
    if (!tools.has(toolCallId)) {
      update(s.id,{sessionUpdate:'tool_call',toolCallId,title,kind:'other',status:'pending',rawInput:t.args?.text});
      tools.add(toolCallId);
    }
    update(s.id,{sessionUpdate:'tool_call_update',toolCallId,status,content,rawOutput:t.result?.text});
  }
}
async function load(p) {
  const mapped = await projectFor(p.cwd);
  const s = await readJson(stateFile(p.sessionId));
  if (s.id !== p.sessionId || s.cwd !== mapped.cwd || s.projectId !== mapped.projectId) throw new Error('ACP workspace mapping changed; refusing to resume');
  if (sessions.has(s.id)) throw new Error('ACP session is already loaded');
  if (s.pending) {
    // Never resend an uncertain input. A recorded matching turn end is the recovery proof.
    let turn, candidate, matched = false;
    let ended = false;
    await pages(s.id,0,e=>{
      if (e.kind === 'turn_start') candidate = e.turnId;
      if (e.kind === 'user_message' && e.inputId === s.pending) { matched = true; turn = e.turnId || candidate; }
      if (matched && !turn && e.kind === 'turn_start') turn = e.turnId;
      if (turn && e.kind === 'turn_end' && e.turnId === turn) ended = true;
    });
    if (!ended) throw new Error('Prior CoS input has no confirmed end; inspect the original CoS chat. No message was resent.');
    s.pending = null; s.started = true; await save(s);
  }
  if (s.started) {
    const detail = await api(sessionRoute(s.id) + '?live=1');
    if (detail.session.projectId !== s.projectId || detail.session.origin?.kind === 'worker' || detail.session.origin?.kind === 'helper') throw new Error('CoS session/project mismatch');
    if (detail.live?.activeTurnId || detail.session.activeTurnId) throw new Error('CoS session has an active turn; finish it in CoS first');
    const history = new Map();
    await pages(s.id,0,e=>history.set(e.position,e));
    const seen = new Map(), tools = new Set();
    for (const e of [...history.values()].sort((a,b)=>a.position-b.position)) render(s,e,seen,tools,true);
  }
  sessions.set(s.id,s);
  return models(s);
}
async function prompt(p) {
  const s = getSession(p.sessionId);
  if (s.active || s.pending) throw new Error('ACP session already has an active or unresolved input');
  if (!Array.isArray(p.prompt) || p.prompt.some(b=>b.type !== 'text' || typeof b.text !== 'string')) throw new Error('CoS ACP supports text prompts only');
  const text = p.prompt.map(b=>b.text).join('\n').trim();
  if (!text || text.length > 64000) throw new Error('Prompt must contain 1–64000 characters');
  const op = {cancel:false};
  s.active = op;
  let inputId, cursor = 0, turnId, matched = false, candidate, end, receipt, stopped = false;
  const seen = new Map(), tools = new Set();
  try {
    if (s.started) {
      const detail = await api(sessionRoute(s.id)+'?live=1');
      if (detail.session.projectId !== s.projectId || detail.live?.activeTurnId || detail.session.activeTurnId) throw new Error('CoS project mismatch or active turn');
      cursor = await pages(s.id,0,()=>{});
    }
    if (op.cancel) return {stopReason:'cancelled'};
    inputId = s.started ? randomUUID() : s.id;
    const body = {id:inputId,text,...(s.started ? {sessionId:s.id} : {projectId:s.projectId})};
    if (s.choice !== 'default') {
      const selection = choices.find(c=>c.modelId===s.choice);
      if (!selection) throw new Error('Selected ChatGPT model/effort is no longer available');
      body.model = selection.model; body.reasoningEffort = selection.effort;
    }
    s.pending = inputId;
    await save(s);
    try {
      receipt = (await api('/v1/inputs',body)).input;
    } catch (error) {
      // An HTTP rejection is not an ambiguous transport failure. Do not retry either.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && !['already_delivered','id_conflict','not_delivered'].includes(error.code)) {
        s.pending = null; await save(s);
      }
      throw error;
    }
    if (receipt.sessionId !== s.id) throw new Error('CoS returned a different session ID');
    const deadline = Date.now()+60*60*1000;
    let nextReceipt = 0;
    const buffered = [];
    while (Date.now() < deadline) {
      if (Date.now() >= nextReceipt) {
        const inputs = await api('/v1/inputs?limit=500');
        receipt = inputs.inputs.find(i=>i.id===inputId) ?? receipt;
        nextReceipt = Date.now()+3000;
        if (receipt.delivery === 'not_sent') {
          s.pending = null;
          if (!s.started) {
            try { s.started = !!(await api(sessionRoute(s.id))).session.conversationId; }
            catch (e) { if (!(e instanceof ApiError && e.status===404)) throw e; }
          }
          await save(s);
          if (!s.started) { s.pending = inputId; await save(s); }
          if (op.cancel) return {stopReason:'cancelled'};
          throw new Error('CoS input was not delivered; inspect its outbox or create a new ACP session');
        }
      }
      try {
        cursor = await pages(s.id,cursor,e=>{
          if (e.kind === 'turn_start') candidate = e.turnId;
          if (e.kind === 'user_message' && (e.inputId === inputId || (receipt.messageId && e.messageId===receipt.messageId))) {
            matched = true; turnId = e.turnId || candidate;
          }
          if (matched && !turnId && e.kind==='turn_start') turnId=e.turnId;
          if (!matched || !turnId) {
            if (buffered.length < 1000) buffered.push(e);
            return;
          }
          for (const item of [...buffered.splice(0),e]) {
            if (item.turnId !== turnId) continue;
            render(s,item,seen,tools);
            if (item.kind === 'turn_end') end = item;
          }
        });
      } catch(e) {
        if (!(e instanceof ApiError && (e.status===404 || e.status===503))) throw e;
      }
      if (end) {
        s.started = true; s.pending = null; await save(s);
        const outcome = String(end.outcome ?? '').toLowerCase();
        if (['stopped','cancelled','canceled','interrupted'].includes(outcome)) return {stopReason:'cancelled'};
        if (['completed','complete','success','finished','ok','end_turn'].includes(outcome)) return {stopReason:'end_turn'};
        if (['error','failed','blocked','timeout','aborted'].includes(outcome)) throw new Error('CoS turn ended: '+outcome);
        // The explicit turn_end event proves completion, but not success for unknown outcomes.
        throw new Error('CoS turn ended with unrecognized outcome: '+outcome);
      }
      if (op.cancel && !stopped) {
        if (turnId) {
          try { await api(sessionRoute(s.id)+'/stop',{turnId}); }
          catch(e) { if (!(e instanceof ApiError && e.code==='turn_not_running')) throw e; }
          stopped = true;
        } else if (!op.cancelAttempted) {
          op.cancelAttempted = true;
          try { await api('/v1/inputs/'+inputId+'/cancel',{}); }
          catch(e) { if (!(e instanceof ApiError && e.status===409)) throw e; }
        }
      }
      await delay(1000);
    }
    throw new Error('CoS turn timed out; check CoS before retrying. Input was not resent.');
  } finally { s.active = null; }
}

async function dispatch(method,p={}) {
  if (method === 'initialize') {
    const health = await api('/v1/health');
    if (!health.actions?.enabled) throw new Error('Enable CoS Local Control API and Allow actions');
    await catalog();
    initialized = true;
    return {protocolVersion:1,agentInfo:{name:'cos-acp',version:'0.1.0'},agentCapabilities:{loadSession:true,promptCapabilities:{image:false,audio:false,embeddedContext:false}},authMethods:[]};
  }
  if (!initialized) throw new Error('ACP initialize required');
  if ((method==='session/new' || method==='session/load') && p.mcpServers?.length) throw new Error('Configure MCP servers in CoS, not in this adapter');
  switch(method) {
    case 'session/new': {
      const s = {id:randomUUID(),...await projectFor(p.cwd),choice:'default',started:false,pending:null};
      await save(s); sessions.set(s.id,s);
      return {sessionId:s.id,...models(s)};
    }
    case 'session/load': return load(p);
    case 'session/set_model': {
      const s = getSession(p.sessionId);
      if (s.active || s.pending) throw new Error('Cannot change model during an active or unresolved turn');
      if (p.modelId !== 'default' && !choices.some(c=>c.modelId===p.modelId)) throw new Error('Unknown ChatGPT model/effort');
      s.choice=p.modelId; await save(s); return {};
    }
    case 'session/prompt': return prompt(p);
    case 'session/cancel': {
      const s=getSession(p.sessionId);
      if(s.active) s.active.cancel=true;
      return {};
    }
    default: throw Object.assign(new Error('Unsupported ACP method'),{rpcCode:-32601});
  }
}

const lines = createInterface({input:process.stdin,crlfDelay:Infinity});
lines.on('line',line=>{
  let msg;
  try { msg=JSON.parse(line); }
  catch { emit({id:null,error:{code:-32700,message:'Invalid JSON'}}); return; }
  if (!msg || msg.jsonrpc!=='2.0' || typeof msg.method!=='string') return;
  const hasId=Object.hasOwn(msg,'id');
  void dispatch(msg.method,msg.params).then(result=>{
    if(hasId) emit({id:msg.id,result});
  },error=>{
    if(hasId) emit({id:msg.id,error:{code:error.rpcCode ?? -32603,message:error instanceof ApiError ? error.message : String(error.message ?? 'ACP request failed')}});
  });
});
lines.on('close',()=>process.exit(0));
