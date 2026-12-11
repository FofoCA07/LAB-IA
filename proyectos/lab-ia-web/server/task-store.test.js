import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskStore, validateTaskPlan, combineActionStores } from './task-store.js';
import { DatabaseSync } from 'node:sqlite';
import { createConversationProjects } from './conversation-projects.js';
const project={state:'known',id:'a'.repeat(64),name:'Proyecto sintético',canContinue:true};
const plan=(steps=[{action:'verify_context',params:{}},{action:'measure_text',params:{text:'línea\ndos',minLength:1}},{action:'review_plan',params:{}}])=>({objective:'Comprobar plan explícito',steps});
function fixture(){let current=project,time=0,gate=null;const store=createTaskStore({getActiveProject:async()=>{if(gate)await gate;return current;},now:()=>time});return{store,setProject(value){current=value;},setTime(value){time=value;},hold(value){gate=value;}};}
async function readyApproval(f,task){const pending=await f.store.control(task.id,{command:'request_step',version:task.version});return {pending,body:{actionId:pending.approvalId,decision:'approve_once'}};}
test('creación con plan explícito y snapshots independientes',async()=>{
 const f=fixture(),input=plan(),task=await f.store.create(input);input.steps[0].action='shell';
 assert.equal(task.state,'ready');assert.equal(task.steps.length,3);assert.equal(task.completedSteps,0);assert.equal(task.project.id,project.id);
 task.project.name='mutación';assert.equal(f.store.get(task.id).project.name,project.name);
 assert(!JSON.stringify(task).includes('línea'));
});
for(const input of [null,{}, {...plan(),state:'completed'}, {...plan(),project:{id:'forged'}},plan([{action:'shell',params:{command:'rm -rf /'}}]),plan([{action:'verify_context',params:{path:'../../private'}}]),plan([{action:'measure_text',params:{text:'x',minLength:-1}}]),plan([]),plan(Array.from({length:9},()=>({action:'review_plan',params:{}})))])test('rechaza planes manipulados '+JSON.stringify(input).slice(0,80),()=>assert.throws(()=>validateTaskPlan(input)));
test('pasos múltiples requieren aprobaciones individuales y resultados reales',async()=>{
 const f=fixture();let task=await f.store.create(plan());
 for(let i=0;i<3;i++){
  const {body}=await readyApproval(f,task);
  assert.equal((await f.store.decide(body)).status,200);task=f.store.get(task.id);assert.equal(task.completedSteps,i+1);
 }
 assert.equal(task.state,'completed');assert.equal(task.steps[1].result.characters,9);assert.equal(task.steps[1].result.lines,2);
 assert.equal(task.steps[2].result.previouslyCompleted,2);assert.equal(task.history.at(-1).state,'completed');
});
test('no ejecuta sin aprobación ni acepta transiciones o versiones inventadas',async()=>{
 const f=fixture(),task=await f.store.create(plan());
 await assert.rejects(f.store.control(task.id,{command:'resume',version:task.version}));
 await assert.rejects(f.store.control(task.id,{command:'request_step',version:99}));
 assert.equal((await f.store.decide({actionId:'inventado',decision:'approve_once'})).status,409);
 assert.equal(f.store.get(task.id).completedSteps,0);
});
for(const command of ['pause','cancel'])test(command+' invalida aprobaciones y conserva recibo',async()=>{
 const f=fixture(),task=await f.store.create(plan());const {pending,body}=await readyApproval(f,task);
 const changed=await f.store.control(task.id,{command,version:pending.version});
 assert.equal(changed.state,command==='pause'?'paused':'cancelled');assert.equal((await f.store.decide(body)).status,409);
 assert.equal(f.store.listActions().actions[0].state,'expired');assert.equal(changed.completedSteps,0);
});
test('reanudar exige una aprobación nueva y no ejecuta por sí solo',async()=>{
 const f=fixture(),task=await f.store.create(plan());let {pending,body}=await readyApproval(f,task);
 let changed=await f.store.control(task.id,{command:'pause',version:pending.version});
 changed=await f.store.control(task.id,{command:'resume',version:changed.version});
 const next=await readyApproval(f,changed);assert.notEqual(next.body.actionId,body.actionId);assert.equal(changed.completedSteps,0);
 assert.equal((await f.store.decide(body)).status,409);
});
test('denegar pausa sin ejecutar',async()=>{
 const f=fixture(),task=await f.store.create(plan());const {body}=await readyApproval(f,task);
 assert.equal((await f.store.decide({...body,decision:'deny'})).status,200);assert.equal(f.store.get(task.id).state,'paused');
});
test('expiración es conservadora y no recicla autorizaciones',async()=>{
 const f=fixture(),task=await f.store.create(plan());const {body}=await readyApproval(f,task);f.setTime(300000);
 assert.equal((await f.store.decide(body)).status,409);assert.equal(f.store.get(task.id).state,'paused');
});
test('contexto distinto o desconocido impide creación o ejecución',async()=>{
 const f=fixture(),task=await f.store.create(plan());const {body}=await readyApproval(f,task);
 f.setProject({...project,id:'b'.repeat(64)});assert.equal((await f.store.decide(body)).status,422);assert.equal(f.store.get(task.id).steps[0].result,null);
 f.setProject(null);await assert.rejects(f.store.create(plan()));
});
test('doble aprobación concurrente ejecuta una sola vez',async()=>{
 const f=fixture(),task=await f.store.create(plan());const {body}=await readyApproval(f,task);
 const results=await Promise.all([f.store.decide(body),f.store.decide(body)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal(f.store.get(task.id).steps[0].attempts,1);
});
test('dos solicitudes concurrentes no publican dos aprobaciones',async()=>{
 const f=fixture(),task=await f.store.create(plan());
 const results=await Promise.allSettled([f.store.control(task.id,{command:'request_step',version:task.version}),f.store.control(task.id,{command:'request_step',version:task.version})]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.store.listActions().actions.length,1);
});
for(const command of ['pause','cancel'])test(command+' durante await impide resultado obsoleto y nuevas acciones',async()=>{
 const f=fixture(),task=await f.store.create(plan());const {body}=await readyApproval(f,task);
 let release;f.hold(new Promise(resolve=>{release=resolve;}));const running=f.store.decide(body);
 const observed=f.store.get(task.id);assert.equal(observed.state,'running');
 const changed=await f.store.control(task.id,{command,version:observed.version});assert.equal(changed.state,command==='pause'?'pausing':'cancelling');
 release();await running;assert.equal(f.store.get(task.id).state,command==='pause'?'paused':'cancelled');assert.equal(f.store.get(task.id).completedSteps,0);
});
test('errores sanitizados, reintento idempotente y tope de intentos',async()=>{
 const f=fixture();let task=await f.store.create(plan([{action:'measure_text',params:{text:'',minLength:3}}]));
 for(let attempt=0;attempt<3;attempt++){
  const {body}=await readyApproval(f,task);assert.equal((await f.store.decide(body)).status,422);task=f.store.get(task.id);
  assert.equal(task.state,'failed');assert.equal(task.steps[0].error,'STEP_NOT_VERIFIED');
  if(attempt<2)task=await f.store.control(task.id,{command:'retry',version:task.version});
 }
 await assert.rejects(f.store.control(task.id,{command:'retry',version:task.version}));
});
test('expiración de sesión durante comprobación no completa el paso',async()=>{
 const f=fixture(),task=await f.store.create(plan());const {body}=await readyApproval(f,task);let checks=0;
 const result=await f.store.decide(body,{authorize:()=>{checks++;if(checks>1)throw Object.assign(Error('PRIVATE_TOKEN'),{status:401});}});
 assert.equal(result.status,401);assert(!JSON.stringify(f.store.get(task.id)).includes('PRIVATE_TOKEN'));assert.equal(f.store.get(task.id).completedSteps,0);
});
test('reinicio pierde tareas explícitamente; no existe reanudación automática',async()=>{
 const f=fixture(),task=await f.store.create(plan());await readyApproval(f,task);
 const restarted=fixture();assert.deepEqual(restarted.store.list(),[]);assert.deepEqual(restarted.store.listActions(),{actions:[]});
});
test('lista cerrada no interpreta comandos o rutas como ejecución',async()=>{
 const f=fixture(),task=await f.store.create(plan([{action:'measure_text',params:{text:'$(touch /private) ../../secret',minLength:1}}]));
 const {body}=await readyApproval(f,task);assert.equal((await f.store.decide(body)).status,200);
 assert.equal(f.store.get(task.id).steps[0].result.characters,30);
});
test('capacidad acotada y agregación no alteran el store de lecturas',async()=>{
 const store=createTaskStore({getActiveProject:async()=>project,maxTasks:1});await store.create(plan());await assert.rejects(store.create(plan()));
 let reads=0;const f=fixture();const combined=combineActionStores({listActions:()=>({actions:[]}),decide:()=>{reads++;return {status:409};}},f.store);
 combined.decide({actionId:'no-task',decision:'deny'});assert.equal(reads,1);assert.deepEqual(combined.listActions(),{actions:[]});
});

test('fallo de admisión conserva diagnóstico y permite reconciliación explícita',async()=>{
 const f=fixture(),task=await f.store.create(plan());
 f.setProject({...project,id:'b'.repeat(64)});
 await assert.rejects(f.store.control(task.id,{command:'request_step',version:task.version}));
 const failed=f.store.get(task.id);assert.equal(failed.state,'paused');assert(failed.error);
 assert.equal(f.store.listActions().actions.length,0);
 f.setProject(project);
 const resumed=await f.store.control(task.id,{command:'resume',version:failed.version});
 assert.equal(resumed.error,null);assert.equal(resumed.completedSteps,0);
});
test('expiración durante ejecución no publica resultado',async()=>{
 const f=fixture(),task=await f.store.create(plan());const {body}=await readyApproval(f,task);
 let release;f.hold(new Promise(resolve=>{release=resolve;}));const running=f.store.decide(body);
 f.setTime(300000);release();assert.equal((await running).status,422);
 assert.equal(f.store.get(task.id).completedSteps,0);
});
test('fallo de proveedor no filtra mensajes ni produce resultados',async()=>{
 let fail=false;
 const store=createTaskStore({getActiveProject:async()=>{if(fail)throw Error('/private/token-secret');return project;}});
 const task=await store.create(plan());const pending=await store.control(task.id,{command:'request_step',version:task.version});
 fail=true;await store.decide({actionId:pending.approvalId,decision:'approve_once'});
 assert.equal(store.get(task.id).state,'failed');assert.doesNotMatch(JSON.stringify(store.list()),/private|token-secret/);
});
test('compatibilidad LAB-WEB-03: contexto real del servicio y SQLite en memoria',async t=>{
 const database=new DatabaseSync(':memory:');t.after(()=>database.close());
 database.exec('CREATE TABLE conversaciones(id INTEGER PRIMARY KEY)');
 let workspace='/synthetic/project';
 const projects=createConversationProjects({database,
  inspectActive:async()=>({active:true,running:true,workspace}),
  readRecentWorkspaces:async()=>'',realpath:async path=>path,
  stat:async()=>({isDirectory:()=>true,dev:1,ino:123}),
 });
 const store=createTaskStore({getActiveProject:()=>projects.activeContext()});
 const task=await store.create(plan());assert.equal(task.project.name,'project');
 assert.equal(task.project.id,(await projects.activeContext()).id);
 const pending=await store.control(task.id,{command:'request_step',version:task.version});
 workspace='/synthetic/different';
 assert.equal((await store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,422);
 assert.equal(store.get(task.id).completedSteps,0);
 assert.equal(database.prepare('SELECT count(*) AS n FROM conversation_projects').get().n,0);
});
