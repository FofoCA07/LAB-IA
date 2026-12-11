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
const plan={objective:'Propuesta HTTP',steps:[{action:'read_file',params:{path:'example.txt'}},{action:'prepare_proposal',params:{sourceStep:1,proposedContent:'Contenido propuesto explícito.'}}]};
async function source(f){const task=(await f.send('/api/tasks','POST',plan)).body;const pending=(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;assert.equal((await f.send('/api/actions/decision','POST',{actionId:pending.approvalId,decision:'approve_once'})).status,200);return(await f.send('/api/tasks/'+task.id)).body;}
async function requestProposal(f,task){return(await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'request_step',version:task.version})).body;}
test('HTTP: permisos y aprobación separada, propuesta no aplicable y rechazo versionado',async t=>{
 const f=await fixture(t),task=await source(f),p=await requestProposal(f,task);
 const body={actionId:p.approvalId,decision:'approve_once'};
 for(const [headers,status] of [[{cookie:undefined},401],[{'x-lab-csrf':'bad'},403],[{origin:'http://evil.test'},403]])assert.equal((await f.send('/api/actions/decision','POST',body,headers)).status,status);
 assert.equal(f.store.get(task.id).steps[1].result,null);
 assert.equal((await f.send('/api/actions/decision','POST',body)).status,200);
 let result=(await f.send('/api/tasks/'+task.id)).body;const proposal=result.steps[1].result;assert.equal(proposal.applicable,false);assert.equal(proposal.originalContent,'Texto autorizado, solo fixture.');
 assert.equal((await f.send('/api/actions/decision','POST',body)).status,409);
 assert.equal((await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'reject_proposal',version:result.version-1,stepId:proposal.stepId})).status,409);
 assert.equal((await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'reject_proposal',version:result.version,stepId:proposal.stepId})).status,200);
 result=(await f.send('/api/tasks/'+task.id)).body;assert.equal(result.steps[1].result.state,'rejected');
});
test('HTTP: sesión revocada tras preparar no puede generar diff',async t=>{const f=await fixture(t),task=await source(f),p=await requestProposal(f,task);f.security.revokeSession(f.session.sessionId);assert.equal((await f.send('/api/actions/decision','POST',{actionId:p.approvalId,decision:'approve_once'})).status,401);assert.equal(f.store.get(task.id).steps[1].result,null);});
test('HTTP: rechazo no puede referenciar una propuesta ajena',async t=>{const f=await fixture(t),task=await source(f);assert.equal((await f.send(`/api/tasks/${task.id}/control`,'POST',{command:'reject_proposal',version:task.version,stepId:'forged'})).status,409);});
