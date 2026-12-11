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
 await writeFile(join(workspace,'example.txt'),'Texto autorizado, solo fixture.');
 const info=await stat(workspace);const project={path:workspace,name:'Fixture HTTP',id:createHash('sha256').update(JSON.stringify([workspace,info.dev,info.ino])).digest('hex')};
 let available=true;let preparation=0;let projectHook=async()=>{};
 const reader=createTaskFileReader({getProject:async()=>{preparation++;await projectHook(preparation);return available?project:null;},git:async(cwd,args)=>{assert.equal(cwd,workspace);assert.deepEqual(args,['ls-files','--stage','-z','--','example.txt']);return `100644 ${'a'.repeat(40)} 0\texample.txt\0`;}});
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
const plan={objective:'Lectura HTTP real',steps:[{action:'read_file',params:{path:'example.txt'}},{action:'inspect_read_result',params:{sourceStep:1}}]};
test('HTTP real con lector real: sin aprobación no hay contenido; dos pasos aprobados',async t=>{
 const f=await fixture(t);let task=(await f.send('/api/tasks','POST',plan)).body;
 assert.equal(task.steps[0].result,null);let pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;
 assert.equal(pending.steps[0].result,null);assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,200);
 task=(await f.send('/api/tasks/'+task.id)).body;assert.equal(task.steps[0].result.content,'Texto autorizado, solo fixture.');assert(!JSON.stringify(task).includes(f.project.path));
 pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;
 await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'});task=(await f.send('/api/tasks/'+task.id)).body;assert.equal(task.state,'completed');
});
test('HTTP: permisos, CSRF, origen y sesión impiden abrir archivos',async t=>{
 const f=await fixture(t);const task=(await f.send('/api/tasks','POST',plan)).body;
 for(const [headers,status] of [[{cookie:undefined},401],[{'x-lab-csrf':'bad'},403],[{origin:'http://evil.test'},403]])assert.equal((await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version},headers)).status,status);
 assert.equal(f.preparation(),0);f.security.revokeSession(f.session.sessionId);assert.equal((await f.send('/api/tasks')).status,401);
});
test('HTTP: no se amplía aprobación a otro archivo o tarea ni se acepta traversal',async t=>{
 const f=await fixture(t);assert.equal((await f.send('/api/tasks','POST',{...plan,steps:[{action:'read_file',params:{path:'../../private.txt'}}]})).status,400);
 const task=(await f.send('/api/tasks','POST',plan)).body;const pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;
 assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once',path:'other.txt'})).status,400);assert.equal(f.store.get(task.id).completedSteps,0);
 assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,200);assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,409);
});
test('HTTP: proyecto retirado tras aprobar no produce contenido ni error privado',async t=>{
 const f=await fixture(t),task=(await f.send('/api/tasks','POST',plan)).body;const pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;
 f.setUnavailable();assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,422);
 const current=(await f.send('/api/tasks/'+task.id)).body;assert.equal(current.steps[0].result,null);assert.equal(current.steps[0].errorCode,'READ_UNAVAILABLE');assert(!JSON.stringify(current).includes(f.project.path));
});

test('HTTP: logout durante lectura real descarta contenido antes de publicarlo',async t=>{
 const f=await fixture(t),task=(await f.send('/api/tasks','POST',plan)).body;
 const pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;
 const before=f.preparation();let release,entered;
 const waiting=new Promise(resolve=>{entered=resolve;});
 f.setProjectHook(async calls=>{if(calls===before+2){entered();await new Promise(resolve=>{release=resolve;});}});
 const running=f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'});
 await waiting;f.security.revokeSession(f.session.sessionId);release();
 assert.equal((await running).status,401);assert.equal(f.store.get(task.id).steps[0].result,null);assert.equal(f.store.get(task.id).completedSteps,0);
});
