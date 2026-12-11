import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createTaskFileReader } from './task-file-reader.js';
import { createTaskStore, validateTaskPlan } from './task-store.js';
import { parseTaskList, explicitTaskPlan, taskApprovalDescription, canRetryTask } from '../src/task-plan.js';
import { validTaskSyntax } from '../shared/task-syntax-contract.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const input = (content='export const value = 2;\n') => ({objective:'Validación aislada',steps:[
 {action:'read_file',params:{path:'example.js'}}, {action:'prepare_proposal',params:{sourceStep:1,proposedContent:content}},
 {action:'validate_proposal',params:{proposalStep:2}}, {action:'analyze_syntax',params:{validationStep:3,language:'javascript'}}]});
async function fixture(t, options={}) {
 const workspace=await fs.mkdtemp('/tmp/lab-copy-test-');t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
 const path=join(workspace,'example.js'),original='export const value = 1;\n';await fs.writeFile(path,original);
 const info=await fs.stat(workspace),project={path:workspace,name:'Proyecto sintético',id:hash(JSON.stringify([workspace,info.dev,info.ino]))};
 let current=project,time=Date.now(),ioHook=async()=>{};const directories=[],writes=[];
 t.after(async()=>{for(const directory of directories)await fs.rm(directory,{recursive:true,force:true});});
 const io={...fs, mkdtemp:async prefix=>{
  assert.equal(prefix,'/tmp/lab-task-copy-');const directory=await fs.mkdtemp(prefix);directories.push(directory);await ioHook('created',directory);return directory;
 },open:async(...args)=>{
  const handle=await fs.open(...args);return new Proxy(handle,{get(target,key){
   if(key==='write')return async(...values)=>{writes.push(Buffer.from(values[0]));await ioHook('write',directories.at(-1));return target.write(...values);};
   const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }});
 },...options.io};
 const reader=createTaskFileReader({getProject:async()=>current,git:async(cwd,args)=>{assert.equal(cwd,workspace);assert.deepEqual(args,['ls-files','--stage','-z','--','example.js']);return `100644 ${'a'.repeat(40)} 0\texample.js\0`;}});
 const store=createTaskStore({getActiveProject:async()=>current?{...current,state:'known',canContinue:true}:null,fileReader:reader,validationIo:io,now:()=>time,...options.store});
 return{workspace,path,project,original,reader,store,io,directories,writes,setProject:value=>{current=value;},expire:()=>{time+=600001;},hook:value=>{ioHook=value;}};
}
async function request(f,id){const t=f.store.get(id);return f.store.control(id,{command:'request_step',version:t.version});}
async function execute(f,id){const p=await request(f,id);return f.store.decide({actionId:p.approvalId,decision:'approve_once'});}
async function proposed(f,content){let task=await f.store.create(input(content));assert.equal((await execute(f,task.id)).status,200);assert.equal((await execute(f,task.id)).status,200);return f.store.get(task.id);}
async function unchanged(f){assert.equal(await fs.readFile(f.path,'utf8'),f.original);}
async function cleaned(f){for(const d of f.directories)await assert.rejects(fs.stat(d),{code:'ENOENT'});}

async function validated(f,content){const task=await proposed(f,content);assert.equal((await execute(f,task.id)).status,200);return f.store.get(task.id);}
async function workerFixture(t,code,onWorker=()=>{}){const directory=await fs.mkdtemp('/tmp/lab-syntax-step-');t.after(()=>fs.rm(directory,{recursive:true,force:true}));const url=new URL('file://'+directory+'/worker.mjs');await fs.writeFile(url,code);return options=>{const w=new Worker(url,options);onWorker(w);return w;};}

test('flujo real de cuatro permisos, copia renovada, hashes y resultado no funcional',async t=>{
 const f=await fixture(t),task=await validated(f),p=await request(f,task.id);assert.equal(f.directories.length,1);
 const receipt=f.store.listActions().actions.at(-1);assert(receipt.resources.join().includes(task.steps[2].id));assert(receipt.resources.join().includes(task.steps[1].result.proposalId));assert(taskApprovalDescription(p).includes('solo parsing'));
 assert.equal((await f.store.decide({actionId:p.approvalId,decision:'approve_once'})).status,200);
 const final=f.store.get(task.id),r=final.steps[3].result;assert(validTaskSyntax(r));assert.equal(final.state,'completed');assert.equal(r.status,'VALID');assert.equal(r.contentHash,hash('export const value = 2;\n'));assert.equal(r.validationStepId,final.steps[2].id);assert.equal(r.validationVersion,final.steps[2].result.version);assert.equal(r.copyCleaned,true);assert.equal(r.functionalTests,false);assert.equal(f.directories.length,2);assert.equal(new Set(f.directories).size,2);assert.equal(parseTaskList({tasks:[final],volatile:true}).length,1);await unchanged(f);await cleaned(f);
});
test('INVALID queda visible como fallo y no admite reintento inútil',async t=>{
 const f=await fixture(t),task=await validated(f,'export const value = ;');assert.equal((await execute(f,task.id)).status,200);
 const final=f.store.get(task.id);assert.equal(final.state,'failed');assert.equal(final.completedSteps,3);assert.equal(final.steps[3].result.status,'INVALID');assert.equal(final.steps[3].result.diagnostics[0].line,1);assert.equal(canRetryTask(final),false);assert.equal(parseTaskList({tasks:[final],volatile:true}).length,1);await assert.rejects(f.store.control(task.id,{command:'retry',version:final.version}));await unchanged(f);await cleaned(f);
});
test('UNSUPPORTED se registra sin parser y nunca como paso PASS',async t=>{
 const f=await fixture(t,{store:{syntaxWorkerFactory:()=>assert.fail('unsupported parser')}});const plan=input();plan.steps[3].params.language='python';const created=await f.store.create(plan);
 for(let i=0;i<4;i++)assert.equal((await execute(f,created.id)).status,200);
 const task=f.store.get(created.id);assert.equal(task.state,'failed');assert.equal(task.steps[3].result.status,'UNSUPPORTED');assert.equal(task.steps[3].result.parser,null);assert.equal(canRetryTask(task),false);assert.equal(parseTaskList({tasks:[task],volatile:true}).length,1);await unchanged(f);await cleaned(f);
});
for(const [name,change]of[
 ['sin validación',p=>{p.steps[3].params.validationStep=2;}], ['referencia futura',p=>{p.steps[3].params.validationStep=4;}],
 ['otra tarea',p=>{p.steps[3].params.taskId=randomUUID();}], ['contenido arbitrario',p=>{p.steps[3].params.content='code';}],
 ['ID arbitrario',p=>{p.steps[3].params.proposalId=randomUUID();}], ['lenguaje desconocido',p=>{p.steps[3].params.language='shell';}], ['lenguaje manipulado',p=>{p.steps[3].params.language=['javascript'];}],
 ['duplicación',p=>{p.steps.push(structuredClone(p.steps[3]));}],
])test('contrato cerrado '+name,()=>{const p=input();change(p);assert.throws(()=>validateTaskPlan(p));});
for(const kind of ['changed','project','unavailable'])test('análisis obsoleto rechazado '+kind,async t=>{
 const f=await fixture(t),task=await validated(f);if(kind==='changed')await fs.writeFile(f.path,'external');if(kind==='project')f.setProject({...f.project,id:'b'.repeat(64)});if(kind==='unavailable')f.setProject(null);
 const pending=await request(f,task.id).catch(()=>null);if(pending)assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,422);assert.equal(f.store.get(task.id).steps[3].result,null);assert.equal(f.directories.length,1);await cleaned(f);
});
for(const command of ['pause','cancel'])test(command+' durante parser termina worker y limpia copia',async t=>{
 let f,worker;const makeWorker=await workerFixture(t,'while(true){}',w=>{worker=w;w.once('online',()=>{const current=f.store.list()[0];void f.store.control(current.id,{command,version:current.version});});});
 f=await fixture(t,{store:{syntaxWorkerFactory:makeWorker}});const task=await validated(f);assert.equal((await execute(f,task.id)).status,422);const final=f.store.get(task.id);assert.equal(final.state,command==='pause'?'paused':'cancelled');assert.equal(final.steps[3].result,null);assert.equal(worker.threadId,-1);await unchanged(f);await cleaned(f);
});
test('timeout real conserva ERROR y permite reintento con autorización nueva',async t=>{
 let worker;const makeWorker=await workerFixture(t,'while(true){}',w=>{worker=w;});let calls=0;
 const f=await fixture(t,{store:{syntaxWorkerFactory:options=>++calls===1?makeWorker(options):new Worker(new URL('./task-syntax-worker.js',import.meta.url),options)}}),task=await validated(f);
 assert.equal((await execute(f,task.id)).status,422);let final=f.store.get(task.id);assert.equal(final.steps[3].result.status,'ERROR');assert.equal(final.steps[3].result.diagnostics[0].code,'PARSER_TIMEOUT');assert.equal(worker.threadId,-1);assert(canRetryTask(final));assert.equal(parseTaskList({tasks:[final],volatile:true}).length,1);await cleaned(f);
 await f.store.control(task.id,{command:'retry',version:final.version});assert.equal(f.store.get(task.id).steps[3].result,null);
 assert.equal((await execute(f,task.id)).status,200);final=f.store.get(task.id);assert.equal(final.steps[3].attempts,2);assert.equal(final.steps[3].result.status,'VALID');assert.equal(f.directories.length,3);await unchanged(f);await cleaned(f);
});
test('aprobación caducada y consumida no ejecutan dos análisis',async t=>{
 const f=await fixture(t),task=await validated(f),p=await request(f,task.id);f.expire();assert.equal((await f.store.decide({actionId:p.approvalId,decision:'approve_once'})).status,409);assert.equal(f.directories.length,1);
 let current=f.store.get(task.id);await f.store.control(task.id,{command:'resume',version:current.version});const fresh=await request(f,task.id),body={actionId:fresh.approvalId,decision:'approve_once'};
 assert.deepEqual((await Promise.all([f.store.decide(body),f.store.decide(body)])).map(r=>r.status).sort(),[200,409]);assert.equal(f.directories.length,2);assert.equal((await f.store.decide(body)).status,409);await unchanged(f);await cleaned(f);
});
test('sesión expirada antes del permiso y cancelación previa no inician parser',async t=>{
 const f=await fixture(t),task=await validated(f),p=await request(f,task.id);
 await assert.rejects(f.store.decide({actionId:p.approvalId,decision:'approve_once'},{authorize:()=>{throw Object.assign(Error(),{status:401});}}),{status:401});assert.equal(f.directories.length,1);
 const current=f.store.get(task.id);await f.store.control(task.id,{command:'cancel',version:current.version});await assert.rejects(request(f,task.id));await unchanged(f);await cleaned(f);
});
test('revisión rechazada invalida permiso de análisis pendiente',async t=>{
 const f=await fixture(t),task=await validated(f),p=await request(f,task.id);await f.store.control(task.id,{command:'reject_proposal',version:p.version,stepId:task.steps[1].id});assert.equal((await f.store.decide({actionId:p.approvalId,decision:'approve_once'})).status,409);await assert.rejects(request(f,task.id));assert.equal(f.directories.length,1);await unchanged(f);await cleaned(f);
});
test('cliente rechaza hash, referencias o éxito funcional manipulados',async t=>{
 const f=await fixture(t),task=await validated(f);assert.equal((await execute(f,task.id)).status,200);const final=f.store.get(task.id);
 for(const mutate of [r=>{r.contentHash='a'.repeat(64);},r=>{r.validationStepId=randomUUID();},r=>{r.functionalTests=true;},r=>{r.validationVersion++;},r=>{r.diagnostics=[{message:'<script>PRIVATE</script>'}];}]){const clone=structuredClone(final);mutate(clone.steps[3].result);assert.throws(()=>parseTaskList({tasks:[clone],volatile:true}));}
 assert.deepEqual(validateTaskPlan(explicitTaskPlan('UI',['read_file','prepare_proposal','validate_proposal','analyze_syntax'],'',[{path:'example.js'},{sourceStep:1,proposedContent:'new'},{proposalStep:2},{validationStep:3,language:'javascript'}])).steps,input('new').steps);await unchanged(f);await cleaned(f);
});

test('copia modificada durante análisis no publica el VALID del worker',async t=>{
 let f;const makeWorker=await workerFixture(t,"import {parentPort} from 'node:worker_threads';parentPort.once('message',()=>{parentPort.postMessage({status:'VALID',version:'11.2.0'});parentPort.close();});",w=>{w.once('online',async()=>{await fs.writeFile(f.directories.at(-1)+'/candidate','tampered');w.postMessage('continue');});});
 f=await fixture(t,{store:{syntaxWorkerFactory:makeWorker}});const task=await validated(f);assert.equal((await execute(f,task.id)).status,422);assert.equal(f.store.get(task.id).steps[3].result,null);await unchanged(f);await cleaned(f);
});
test('cleanup fallido durante cancelación del parser no se oculta',async t=>{
 let f;const makeWorker=await workerFixture(t,'while(true){}',w=>{w.once('online',()=>{const current=f.store.list()[0];void f.store.control(current.id,{command:'cancel',version:current.version});});});
 f=await fixture(t,{store:{syntaxWorkerFactory:makeWorker},io:{rmdir:async directory=>{if(f.directories.length>=2)throw Error('private cleanup');await fs.rmdir(directory);}}});
 const task=await validated(f);assert.equal((await execute(f,task.id)).status,422);const final=f.store.get(task.id);assert.equal(final.state,'failed');assert.equal(final.steps[3].errorCode,'COPY_CLEANUP');assert.equal(canRetryTask(final),false);await unchanged(f);
});
