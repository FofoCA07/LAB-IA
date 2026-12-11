import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { createSecurityStore } from './security-store.js';
import { createTaskStore } from './task-store.js';
import { createTaskRoutes } from './task-routes.js';
import { createActionHandlers } from './actions.js';
function fixture(resolveProject){
 const security=createSecurityStore(),session=security.pair(security.createPairing());let inspections=0;
 const store=createTaskStore({getActiveProject:async()=>{inspections++;if(resolveProject)return resolveProject();return {state:'known',canContinue:true,id:'a'.repeat(64),name:'Sintético'};}});
 const json=(res,status,body)=>Object.assign(res,{status,body});
 const routes=createTaskRoutes({store,securityStore:security,json}),actions=createActionHandlers({store,securityStore:security,json});
 async function request(path,method='GET',body={},headers={}){
  const req=Readable.from([JSON.stringify(body)]);Object.assign(req,{url:path,method,headers:{host:'localhost:5173',origin:'http://localhost:5173',cookie:`lab_session=${session.sessionId}`,'x-lab-request':'1','x-lab-csrf':security.getSession(session.sessionId)?.csrfToken,'content-type':'application/json',...headers}});
  const res={setHeader(){},once(){}};if(path==='/api/actions/decision')await actions.decision(req,res);else await routes(req,res);return res;
 }
 return{request,store,security,session,inspections:()=>inspections};
}
const plan={objective:'Tarea sintética',steps:[{action:'verify_context',params:{}}]};
test('rutas: ciclo completo comparte aprobación existente y no permite estado cliente',async()=>{
 const f=fixture();const created=await f.request('/api/tasks','POST',plan);assert.equal(created.status,201);
 const task=created.body;const pending=await f.request(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version});assert.equal(pending.status,200);
 assert.equal((await f.request('/api/actions/decision','POST',{actionId:pending.body.approvalId,decision:'approve_once'})).status,200);
 assert.equal((await f.request('/api/tasks/'+task.id)).body.state,'completed');
 assert.equal((await f.request('/api/tasks','POST',{...plan,state:'completed'})).status,400);
});
for(const [headers,status] of [[{cookie:undefined},401],[{'x-lab-csrf':'forged'},403],[{origin:'http://evil.test'},403],[{host:'evil.test'},403],[{'content-type':'text/plain'},415]])test('rutas rechazan antes de efecto '+JSON.stringify(headers),async()=>{
 const f=fixture();assert.equal((await f.request('/api/tasks','POST',plan,headers)).status,status);assert.equal(f.inspections(),0);assert.deepEqual(f.store.list(),[]);
});
test('sesión revocada y path traversal no obtienen tareas ni ejecutan pasos',async()=>{
 const f=fixture();assert.equal((await f.request('/api/tasks/../../private')).status,404);
 f.security.revokeSession(f.session.sessionId);assert.equal((await f.request('/api/tasks')).status,401);assert.equal(f.inspections(),0);
});
test('contratos de método, JSON y versiones son cerrados',async()=>{
 const f=fixture();assert.equal((await f.request('/api/tasks','DELETE')).status,405);
 assert.equal((await f.request('/api/tasks?state=completed')).status,400);
 const created=await f.request('/api/tasks','POST',plan);
 assert.equal((await f.request(`/api/tasks/${created.body.id}/control`,'POST',{command:'cancel',version:999})).status,409);
 assert.equal((await f.request(`/api/tasks/${created.body.id}/control`,'POST',{command:'shell',version:created.body.version})).status,400);
});

test('revocación durante aprobación se revalida en el handler real',async()=>{
 let release,hold=false;
 const project={state:'known',canContinue:true,id:'a'.repeat(64),name:'Sintético'};
 const f=fixture(async()=>{if(hold)await new Promise(resolve=>{release=resolve;});return project;});
 const task=(await f.request('/api/tasks','POST',plan)).body;
 const pending=(await f.request(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;
 hold=true;
 const result=f.request('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'});
 while(!release)await new Promise(resolve=>setImmediate(resolve));
 f.security.revokeSession(f.session.sessionId);release();
 assert.equal((await result).status,401);
 assert.equal(f.store.get(task.id).completedSteps,0);
 assert.equal(f.store.get(task.id).state,'failed');
});
test('JSON inválido y exceso de body no crean tareas',async()=>{
 const f=fixture();
 assert.equal((await f.request('/api/tasks','POST',null)).status,400);
 assert.equal((await f.request('/api/tasks','POST',{...plan,objective:'x'.repeat(25000)})).status,413);
 assert.equal(f.inspections(),0);
});

test('HTTP aislado: plan de dos pasos, aprobación existente, pausa y cancelación',async t=>{
 const security=createSecurityStore(),session=security.pair(security.createPairing());
 const store=createTaskStore({getActiveProject:async()=>({state:'known',canContinue:true,id:'a'.repeat(64),name:'Sintético'})});
 const json=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
 const tasks=createTaskRoutes({store,securityStore:security,json}),actions=createActionHandlers({store,securityStore:security,json});
 const server=createServer(async(req,res)=>{
  if(req.url==='/api/actions/decision')await actions.decision(req,res);
  else if(!await tasks(req,res))json(res,404,{});
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 async function send(path,method='GET',body){
  const req=httpRequest({hostname:'127.0.0.1',port:server.address().port,path,method,agent:false,headers:{
   host:'localhost:5173',origin:'http://localhost:5173','content-type':'application/json','x-lab-request':'1',
   cookie:`lab_session=${session.sessionId}`,'x-lab-csrf':security.getSession(session.sessionId).csrfToken,
  }});
  req.end(body===undefined?undefined:JSON.stringify(body));const [res]=await once(req,'response');
  let output='';for await(const chunk of res)output+=chunk;
  return{status:res.statusCode,body:JSON.parse(output)};
 }
 const created=await send('/api/tasks','POST',{objective:'Plan HTTP sintético',steps:[...plan.steps,{action:'review_plan',params:{}}]});
 assert.equal(created.status,201);let task=created.body;
 const pending=await send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version});
 assert.equal(pending.status,200);
 assert.equal((await send('/api/actions/decision','POST',{actionId:pending.body.approvalId,decision:'approve_once'})).status,200);
 task=(await send('/api/tasks/'+task.id)).body;assert.equal(task.completedSteps,1);assert.equal(task.state,'ready');
 task=(await send(`/api/tasks/${task.id}/control`,'POST',{command:'pause',version:task.version})).body;
 assert.equal(task.state,'paused');
 task=(await send(`/api/tasks/${task.id}/control`,'POST',{command:'cancel',version:task.version})).body;
 assert.equal(task.state,'cancelled');assert.equal(task.completedSteps,1);
});
