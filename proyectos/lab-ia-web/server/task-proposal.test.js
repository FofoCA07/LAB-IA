import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm, unlink, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTaskFileReader } from './task-file-reader.js';
import { createTaskStore, validateTaskPlan } from './task-store.js';
import { generateDeterministicDiff } from './deterministic-diff.js';
import { createProposalStore } from './proposal-store.js';
import { parseTaskList, explicitTaskPlan } from '../src/task-plan.js';
import { validTaskProposal, taskProposalLimits } from '../shared/task-proposal-contract.js';

const plan = (proposedContent='export const number = 2;\n', path='example.js') => ({objective:'Propuesta explícita',steps:[
  {action:'read_file',params:{path}},{action:'prepare_proposal',params:{sourceStep:1,proposedContent}}]});
async function fixture(t, options={}) {
  const directory=await mkdtemp(join(tmpdir(),'lab-auto-proposal-')); t.after(()=>rm(directory,{recursive:true,force:true}));
  const workspace=join(directory,'workspace');await mkdir(workspace);
  const path=join(workspace,'example.js');await writeFile(path,'export const number = 1;\n');
  const info=await stat(workspace), project={id:createHash('sha256').update(JSON.stringify([workspace,info.dev,info.ino])).digest('hex'),name:'Proyecto sintético',path:workspace};
  let active=project, time=Date.now();
  const reader=createTaskFileReader({getProject:async()=>active,git:async(cwd,args)=>{
    assert.equal(cwd,workspace);assert.deepEqual(args,['ls-files','--stage','-z','--','example.js']);
    return `100644 ${'a'.repeat(40)} 0\texample.js\0`;
  }});
  const store=createTaskStore({getActiveProject:async()=>active?{...active,state:'known',canContinue:true}:null,fileReader:reader,now:()=>time,...options});
  return {store,reader,project,path,workspace,setProject:value=>{active=value;},expire:()=>{time+=600001;}};
}
async function request(f,id) {const task=f.store.get(id);return f.store.control(id,{command:'request_step',version:task.version});}
async function execute(f,id,authorize=()=>{}) {const pending=await request(f,id);return f.store.decide({actionId:pending.approvalId,decision:'approve_once'},{authorize});}
async function readSource(f,input=plan()) {const task=await f.store.create(input);assert.equal((await execute(f,task.id)).status,200);return f.store.get(task.id);}
async function complete(f,input=plan()) {const task=await readSource(f,input);assert.equal((await execute(f,task.id)).status,200);return f.store.get(task.id);}

test('snapshot real, diff reutilizado, vínculos exactos y archivo inalterado',async t=>{
 const f=await fixture(t),before=await readFile(f.path);const task=await complete(f),p=task.steps[1].result;
 assert(validTaskProposal(p));assert.equal(p.applicable,false);assert.equal(p.taskId,task.id);assert.equal(p.stepId,task.steps[1].id);
 assert.equal(p.projectId,task.project.id);assert.equal(p.originalHash,createHash('sha256').update(before).digest('hex'));
 assert(p.patch.includes('-export const number = 1;'));assert(p.patch.includes('+export const number = 2;'));assert.equal(p.added,1);assert.equal(p.removed,1);
 assert.deepEqual(await readFile(f.path),before);assert(!JSON.stringify(task).includes(f.workspace));
 assert.equal(parseTaskList({tasks:[task],volatile:true}).length,1);
 assert.equal(createProposalStore().get(p.proposalId),undefined); // No apply-capable registration.
 const rejected=await f.store.control(task.id,{command:'reject_proposal',version:task.version,stepId:p.stepId});
 assert.equal(rejected.steps[1].result.state,'rejected');assert.equal(rejected.history.at(-1).event,'proposal_rejected');
 await assert.rejects(f.store.control(task.id,{command:'reject_proposal',version:rejected.version,stepId:p.stepId}));
});
for(const [name,change] of [
 ['lectura ausente',p=>{p.steps.shift();}], ['referencia futura',p=>{p.steps[1].params.sourceStep=2;}],
 ['otra tarea',p=>{p.steps[1].params.taskId='inventada';}], ['ruta cliente',p=>{p.steps[1].params.path='other.js';}],
 ['contenido inválido',p=>{p.steps[1].params.proposedContent=null;}], ['demasiado grande',p=>{p.steps[1].params.proposedContent='€'.repeat(3000);}],
 ['UTF-16 inválido',p=>{p.steps[1].params.proposedContent='\ud800';}], ['NUL',p=>{p.steps[1].params.proposedContent='\0';}],
 ['exceso de propuestas',p=>{p.steps.push(p.steps[1],p.steps[1]);}],
])test('contrato rechaza '+name,()=>{const input=plan();change(input);assert.throws(()=>validateTaskPlan(input));});
for(const content of ['', 'export const number = 1;\n','const saludo = "你好 á €";\n','<script>window.pwned=true</script>'])test('contenido explícito literal '+JSON.stringify(content),async t=>{
 const f=await fixture(t),task=await complete(f,plan(content)),p=task.steps[1].result;
 assert.equal(p.proposedContent,content);assert.equal(p.patch==='',content===p.originalContent);assert.equal(await readFile(f.path,'utf8'),'export const number = 1;\n');
});
test('lectura truncada no se usa como original completo',async t=>{
 const f=await fixture(t);await writeFile(f.path,'x'.repeat(9000));const task=await readSource(f);
 assert.equal(task.steps[0].result.outcome,'truncated');assert.equal((await execute(f,task.id)).status,422);assert.equal(f.store.get(task.id).steps[1].result,null);
});
for(const kind of ['changed','symlink','missing','project','unavailable'])test('snapshot incompatible '+kind,async t=>{
 const f=await fixture(t),task=await readSource(f);
 if(kind==='changed')await writeFile(f.path,'modified');
 if(kind==='symlink'){await unlink(f.path);await symlink('/tmp',f.path);}
 if(kind==='missing')await unlink(f.path);
 if(kind==='project')f.setProject({...f.project,id:'b'.repeat(64)});
 if(kind==='unavailable')f.setProject(null);
 const pending=await request(f,task.id).catch(()=>null);
 if(pending)assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,422);
 assert.equal(f.store.get(task.id).steps[1].result,null);
});
test('evidencia no acepta clones ni un hash alterado por el cliente',async t=>{
 const f=await fixture(t),binding=await f.reader.prepare(f.project,'example.js',async()=>{}),r=await f.reader.read(f.project,'example.js',binding,async()=>{});
 await assert.rejects(f.reader.verifySnapshot(f.project,structuredClone(r),async()=>{}));
 r.content='forged';await assert.rejects(f.reader.verifySnapshot(f.project,r,async()=>{}));
});
for(const state of ['pause','cancel'])test(state+' impide nuevas propuestas',async t=>{
 const f=await fixture(t),task=await readSource(f);await f.store.control(task.id,{command:state,version:task.version});await assert.rejects(request(f,task.id));
 assert.equal(f.store.get(task.id).steps[1].result,null);
});
test('aprobación caducada, reutilizada o ajena rechazada',async t=>{
 const f=await fixture(t),task=await readSource(f),pending=await request(f,task.id);f.expire();
 assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,409);
 assert.equal((await f.store.decide({actionId:'forged',decision:'approve_once'})).status,409);
});
test('sesión expirada no publica propuesta',async t=>{
 const f=await fixture(t),task=await readSource(f);
 const result=await execute(f,task.id,()=>{throw Object.assign(Error(),{status:401});}).catch(error=>({status:error.status}));
 assert.equal(result.status,401);assert.equal(f.store.get(task.id).steps[1].result,null);
});
test('concurrencia y reintento no duplican propuestas',async t=>{
 const f=await fixture(t),task=await readSource(f),p=await request(f,task.id),body={actionId:p.approvalId,decision:'approve_once'};
 const results=await Promise.all([f.store.decide(body),f.store.decide(body)]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 assert.equal(f.store.get(task.id).steps.filter(s=>s.result?.kind==='task_proposal').length,1);
 await assert.rejects(f.store.control(task.id,{command:'retry',version:f.store.get(task.id).version}));
});
for(const kind of ['error','oversize','changed_during_diff','cancel','pause','timeout'])test('fallo conservador '+kind,async t=>{
 let f;const diff=async input=>{
  if(kind==='error')throw Error('/private/SECRET');
  if(kind==='oversize')return{path:input.path,changed:true,patch:'x'.repeat(taskProposalLimits.diffBytes+1)};
  if(kind==='changed_during_diff')await writeFile(f.path,'external mutation');
  if(kind==='cancel'||kind==='pause'){const task=f.store.list()[0];await f.store.control(task.id,{command:kind,version:task.version});}
  if(kind==='timeout')await new Promise(resolve=>setTimeout(resolve,3100));
  return {path:input.path,changed:true,patch:`diff --git a/${input.path} b/${input.path}\n--- a/${input.path}\n+++ b/${input.path}\n@@ -1 +1 @@\n-a\n+b\n`};
 };
 f=await fixture(t,{proposalDiff:diff});const task=await readSource(f);assert.equal((await execute(f,task.id)).status,422);
 const after=f.store.get(task.id);assert.equal(after.steps[1].result,null);assert(!JSON.stringify(after).includes('SECRET'));
 if(['pause','cancel'].includes(kind))assert.equal(after.state,kind==='pause'?'paused':'cancelled');
 else if(kind!=='changed_during_diff'){await f.store.control(task.id,{command:'retry',version:after.version});assert.equal(f.store.get(task.id).state,'ready');}
});
test('frontend rechaza vínculos de propuesta manipulados',async t=>{
 const f=await fixture(t),task=await complete(f);
 for(const change of [p=>{p.taskId='00000000-0000-4000-8000-000000000000';},p=>{p.applicable=true;},p=>{p.path='other.js';},p=>{p.originalContent='forged';}]){
  const clone=structuredClone(task);change(clone.steps[1].result);assert.throws(()=>parseTaskList({tasks:[clone],volatile:true}));
 }
 assert.deepEqual(validateTaskPlan(explicitTaskPlan('UI',['read_file','prepare_proposal'],'',[{path:'example.js'},{sourceStep:1,proposedContent:'explicit'}])).steps,plan('explicit').steps);
});

test('resumen cuenta líneas de contenido que parecen cabeceras del diff',async t=>{
 const f=await fixture(t);await writeFile(f.path,'--- original\n');const task=await complete(f,plan('+++ propuesto\n'));
 assert.equal(task.steps[1].result.added,1);assert.equal(task.steps[1].result.removed,1);
});

test('reintento autorizado tras error temporal publica una única propuesta',async t=>{
 let count=0;const f=await fixture(t,{proposalDiff:input=>{if(++count===1)throw Error('temporary');return generateDeterministicDiff(input);}});
 const task=await readSource(f);assert.equal((await execute(f,task.id)).status,422);
 let after=f.store.get(task.id);await f.store.control(task.id,{command:'retry',version:after.version});
 assert.equal((await execute(f,task.id)).status,200);after=f.store.get(task.id);
 assert.equal(after.steps[1].attempts,2);assert.equal(after.steps.filter(s=>s.result?.proposalId).length,1);
});

test('contenido explícito recibido después de leer y antes de una nueva aprobación',async t=>{
 const f=await fixture(t),task=await readSource(f,plan(''));
 const body={command:'set_proposal',version:task.version,stepId:task.steps[1].id,proposedContent:'nuevo texto después de leer'};
 const updated=await f.store.control(task.id,body);assert.equal(updated.version,task.version+1);assert.equal(updated.steps[1].result,null);
 await assert.rejects(f.store.control(task.id,body));const pending=await request(f,task.id);
 await assert.rejects(f.store.control(task.id,{...body,version:pending.version}));
 assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,200);
 assert.equal(f.store.get(task.id).steps[1].result.proposedContent,body.proposedContent);
});
test('cambiar entrada no admite referencia ajena, lectura truncada ni proyecto incompatible',async t=>{
 const f=await fixture(t),task=await readSource(f);
 const body={command:'set_proposal',version:task.version,stepId:task.steps[1].id,proposedContent:'new'};
 await assert.rejects(f.store.control(task.id,{...body,stepId:task.steps[0].id}));
 f.setProject({...f.project,id:'b'.repeat(64)});await assert.rejects(f.store.control(task.id,body));
 assert.equal(f.store.get(task.id).version,task.version);
});

test('entrada posterior requiere lectura previa completa, nunca truncada',async t=>{
 const f=await fixture(t);await writeFile(f.path,'x'.repeat(9000));let task=await f.store.create(plan());
 await assert.rejects(f.store.control(task.id,{command:'set_proposal',version:task.version,stepId:task.steps[1].id,proposedContent:'new'}));
 assert.equal((await execute(f,task.id)).status,200);task=f.store.get(task.id);
 await assert.rejects(f.store.control(task.id,{command:'set_proposal',version:task.version,stepId:task.steps[1].id,proposedContent:'new'}));
});

test('rechazar propuesta invalida otra aprobación pendiente sin atascar la tarea',async t=>{
 const f=await fixture(t),input=plan();input.steps.push({action:'review_plan',params:{}});
 let task=await complete(f,input);const pending=await request(f,task.id);
 task=await f.store.control(task.id,{command:'reject_proposal',version:pending.version,stepId:task.steps[1].id});
 assert.equal(task.state,'ready');assert.equal(task.approvalId,null);
 assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,409);
 assert.equal((await execute(f,task.id)).status,200);assert.equal(f.store.get(task.id).state,'completed');
});
