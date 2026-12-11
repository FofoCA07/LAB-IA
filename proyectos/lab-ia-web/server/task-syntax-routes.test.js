import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createTaskStore, combineActionStores } from './task-store.js';
import { createTaskFileReader } from './task-file-reader.js';
import { createTaskRoutes } from './task-routes.js';
import { createActionHandlers } from './actions.js';
import { createSecurityStore } from './security-store.js';

async function fixture(t) {
 const workspace=await mkdtemp(join(tmpdir(),'lab-task-http-'));t.after(()=>rm(workspace,{recursive:true,force:true}));
 await writeFile(join(workspace,'example.js'),'Texto autorizado, solo fixture.');
 const info=await stat(workspace);const project={path:workspace,name:'Fixture HTTP',id:createHash('sha256').update(JSON.stringify([workspace,info.dev,info.ino])).digest('hex')};
 let available=true;let preparation=0;let projectHook=async()=>{};
 const reader=createTaskFileReader({getProject:async()=>{preparation++;await projectHook(preparation);return available?project:null;},git:async(cwd,args)=>{assert.equal(cwd,workspace);assert.deepEqual(args,['ls-files','--stage','-z','--','example.js']);return `100644 ${'a'.repeat(40)} 0\texample.js\0`;}});
 const store=createTaskStore({getActiveProject:async()=>({...project,state:'known',canContinue:true}),fileReader:reader});
 const security=createSecurityStore(),session=security.pair(security.createPairing()),csrf=security.getSession(session.sessionId).csrfToken;
 const json=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
 const routes=createTaskRoutes({store,securityStore:security,json});const actions=createActionHandlers({store:combineActionStores({listActions:()=>({actions:[]}),decide:()=>({status:409,body:{}})},store),securityStore:security,json});
 const server=createServer(async(req,res)=>{if(req.url==='/api/actions/decision')await actions.decision(req,res);else if(!await routes(req,res))json(res,404,{});});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 async function send(path,method='GET',body,headers={}) {
  const req=request({hostname:'127.0.0.1',port:server.address().port,path,method,agent:false,headers:Object.fromEntries(Object.entries({host:'localhost:5173',origin:'http://localhost:5173',cookie:`lab_session=${session.sessionId}`,'x-lab-request':'1','x-lab-csrf':csrf,'content-type':'application/json',...headers}).filter(([,value])=>value!==undefined))});
  req.end(body===undefined?undefined:JSON.stringify(body));const [res]=await once(req,'response');let data='';for await(const chunk of res)data+=chunk;
  return{status:res.statusCode,body:JSON.parse(data)};
 }
 return{send,store,security,session,project,setUnavailable(){available=false;},preparation:()=>preparation,setProjectHook(value){projectHook=value;}};
}
const plan={objective:'Análisis HTTP',steps:[{action:'read_file',params:{path:'example.js'}},{action:'prepare_proposal',params:{sourceStep:1,proposedContent:'export const value = 2;'}},{action:'validate_proposal',params:{proposalStep:2}},{action:'analyze_syntax',params:{validationStep:3,language:'javascript'}}]};
async function prepared(f,input=plan){let task=(await f.send('/api/tasks','POST',input)).body;for(let i=0;i<3;i++){const pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,200);task=(await f.send('/api/tasks/'+task.id)).body;}return task;}
test('HTTP: cuarto permiso independiente con sesión, CSRF, origen y resultado real',async t=>{
 const f=await fixture(t),task=await prepared(f),path=`/api/tasks/${task.id}/control`;
 for(const [headers,status]of[[{cookie:undefined},401],[{'x-lab-csrf':'bad'},403],[{origin:'http://evil.test'},403]])assert.equal((await f.send(path,'POST',{command:'request_step',version:task.version},headers)).status,status);
 const pending=(await f.send(path,'POST',{command:'request_step',version:task.version})).body,body={actionId:pending.approvalId,decision:'approve_once'};
 assert.equal((await f.send('/api/actions/decision','POST',body,{'x-lab-csrf':'bad'})).status,403);
 assert.equal((await f.send('/api/actions/decision','POST',body)).status,200);const final=(await f.send('/api/tasks/'+task.id)).body;assert.equal(final.steps[3].result.status,'VALID');assert.equal(final.steps[3].result.copyCleaned,true);assert.equal(final.steps[3].result.functionalTests,false);assert(!JSON.stringify(final).includes('/tmp/'));assert.equal((await f.send('/api/actions/decision','POST',body)).status,409);
});
test('HTTP: INVALID no se presenta como tarea completada',async t=>{
 const f=await fixture(t),input=structuredClone(plan);input.steps[1].params.proposedContent='const broken = ;';const task=await prepared(f,input),pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;
 assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,200);const final=f.store.get(task.id);assert.equal(final.state,'failed');assert.equal(final.steps[3].result.status,'INVALID');assert(final.steps[3].result.diagnostics[0].line>0);
});
test('HTTP: sesión revocada y referencias arbitrarias se rechazan',async t=>{
 const f=await fixture(t),input=structuredClone(plan);input.steps[3].params.content='forged';assert.equal((await f.send('/api/tasks','POST',input)).status,400);
 const task=await prepared(f),pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;f.security.revokeSession(f.session.sessionId);assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,401);assert.equal(f.store.get(task.id).steps[3].result,null);
});
test('HTTP: proyecto retirado después del permiso no produce análisis',async t=>{
 const f=await fixture(t),task=await prepared(f),pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;
 f.setUnavailable();assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,422);assert.equal(f.store.get(task.id).steps[3].result,null);
});
