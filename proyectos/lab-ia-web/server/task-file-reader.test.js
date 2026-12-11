import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, stat, rm, symlink, rename, unlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createTaskFileReader, taskReadError } from './task-file-reader.js';
import { validTaskFilePath, taskReadLimits, validTaskReadResult } from '../shared/task-file-contract.js';
import { createTaskStore, validateTaskPlan } from './task-store.js';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'lab-auto-read-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = join(directory, 'project'); await mkdir(workspace); await mkdir(join(workspace, 'src'));
  const path = join(workspace, 'src/example.js'); await writeFile(path, 'export const value = 42;\n');
  const info = await stat(workspace);
  const project = { id: createHash('sha256').update(JSON.stringify([workspace, info.dev, info.ino])).digest('hex'), name: 'Proyecto sintético', path: workspace };
  let current = project;
  const tracked = new Set(['src/example.js','missing.md','large.txt','binary.txt','empty.txt','unicode.txt','sensitive.md','special.txt','hard.txt']);
  const commands = [];
  const git = async (cwd, args) => {
    assert.equal(cwd, workspace);assert.deepEqual(args.slice(0,4),['ls-files','--stage','-z','--']);assert.equal(args.length,5);
    commands.push([...args]);return tracked.has(args[4]) ? `100644 ${'a'.repeat(40)} 0\t${args[4]}\0` : '';
  };
  const reader = createTaskFileReader({getProject:async()=>current,git});
  const store = createTaskStore({getActiveProject:async()=>current?{...current,state:'known',canContinue:true}:null,fileReader:reader});
  return { directory, workspace, path, project, reader, store, git, commands, setProject(value){current=value;} };
}
const plan = path => ({objective:'Lectura supervisada',steps:[{action:'read_file',params:{path}},{action:'inspect_read_result',params:{sourceStep:1}}]});
async function approved(f,path='src/example.js') {
 const task=await f.store.create(plan(path));const pending=await f.store.control(task.id,{command:'request_step',version:task.version});
 return{task,pending,decision:{actionId:pending.approvalId,decision:'approve_once'}};
}
async function rejected(operation,code) {await assert.rejects(operation,error=>{assert.equal(taskReadError(error).code,code);return true;});}

test('lectura real de texto y referencia posterior dentro de la misma tarea',async t=>{
 const f=await fixture(t),a=await approved(f);
 const action=f.store.listActions().actions[0];assert.equal(action.taskId,a.task.id);assert.equal(action.stepId,a.task.steps[0].id);assert.equal(action.version,a.pending.version);assert(action.reason.includes('src/example.js'));assert(action.resources.join().includes('READ una vez'));
 assert.equal((await f.store.decide(a.decision)).status,200);
 let task=f.store.get(a.task.id);assert.equal(task.steps[0].result.content,'export const value = 42;\n');assert.equal(task.steps[0].result.outcome,'complete');assert.equal(task.history.at(-1).stepId,task.steps[0].id);assert(validTaskReadResult(task.steps[0].result));
 assert(!JSON.stringify(task).includes(f.workspace));assert(!JSON.stringify(action).includes('export const'));
 const pending=await f.store.control(task.id,{command:'request_step',version:task.version});assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,200);
 task=f.store.get(task.id);assert.equal(task.state,'completed');assert.equal(task.steps[1].result.sourceStep,1);assert.equal(task.steps[1].result.lines,2);assert.equal(task.steps[1].result.sourceOutcome,'complete');assert(!Object.hasOwn(task.steps[1].result,'content'));
});
for(const path of ['../outside.txt','/etc/passwd','src/../../other.js','src//a.js','src/./a.js','src\\a.js','C:/file.txt','src/%2e%2e/a.js','.env','.git/config','src/.hidden.js','node_modules/pkg/index.js','config/example.js','src/private.js','src/token.txt','src/credentials.md','src/key.pem','file.json','src/file.js\0','src/Ｆile.js'])test('contrato rechaza ruta '+JSON.stringify(path),()=>{
 assert(!validTaskFilePath(path));assert.throws(()=>validateTaskPlan(plan(path)));
});
for(const params of [{sourceStep:0},{sourceStep:2},{sourceStep:1,taskId:'forged'},{sourceStep:'1'}])test('referencia inválida '+JSON.stringify(params),()=>assert.throws(()=>validateTaskPlan({objective:'Referencia',steps:[{action:'read_file',params:{path:'README.md'}},{action:'inspect_read_result',params}]})));
test('referencia solo puede señalar un paso de lectura anterior',()=>assert.throws(()=>validateTaskPlan({objective:'Referencia',steps:[{action:'review_plan',params:{}},{action:'inspect_read_result',params:{sourceStep:1}}]})));
test('archivo inexistente y archivo no rastreado se distinguen sin filtrar rutas',async t=>{
 const f=await fixture(t);await rejected(f.reader.prepare(f.project,'missing.md',async()=>{}),'READ_UNAVAILABLE');
 await writeFile(join(f.workspace,'untracked.txt'),'not authorized');await rejected(f.reader.prepare(f.project,'untracked.txt',async()=>{}),'READ_REJECTED');
});
for(const external of [false,true])test('symlink '+(external?'externo':'interno')+' se rechaza antes de leer',async t=>{
 const f=await fixture(t);const target=external?join(f.directory,'outside.txt'):join(f.workspace,'inside.txt');await writeFile(target,'NO READ');await unlink(f.path);await symlink(target,f.path);
 await rejected(f.reader.prepare(f.project,'src/example.js',async()=>{}),'READ_REJECTED');
});
test('symlink sustituido entre pin y lectura no publica contenido externo',async t=>{
 const f=await fixture(t);const binding=await f.reader.prepare(f.project,'src/example.js',async()=>{});const outside=join(f.directory,'outside.txt');await writeFile(outside,'OUTSIDE_MUST_NOT_APPEAR');let calls=0;
 await assert.rejects(f.reader.read(f.project,'src/example.js',binding,async()=>{if(++calls===3){await rename(f.path,f.path+'.old');await symlink(outside,f.path);}}));
});
test('directorio sustituido por symlink durante lectura se rechaza',async t=>{
 const f=await fixture(t),binding=await f.reader.prepare(f.project,'src/example.js',async()=>{});await mkdir(join(f.directory,'outside'));await writeFile(join(f.directory,'outside/example.js'),'OUTSIDE');let calls=0;
 await assert.rejects(f.reader.read(f.project,'src/example.js',binding,async()=>{if(++calls===3){await rename(join(f.workspace,'src'),join(f.workspace,'old'));await symlink(join(f.directory,'outside'),join(f.workspace,'src'));}}));
});
test('hardlinks y FIFO no se abren para E/S',async t=>{
 const f=await fixture(t);const outside=join(f.directory,'outside.txt');await writeFile(outside,'OUTSIDE');await link(outside,join(f.workspace,'hard.txt'));
 await rejected(f.reader.prepare(f.project,'hard.txt',async()=>{}),'READ_REJECTED');
 // Fixed existing utility, no shell; the only target belongs to this /tmp fixture.
 execFileSync('mkfifo',[join(f.workspace,'special.txt')],{shell:false});
 await rejected(f.reader.prepare(f.project,'special.txt',async()=>{}),'READ_REJECTED');
});
test('archivo enorme se rechaza y lectura de 64 KiB se trunca a 8 KiB',async t=>{
 const f=await fixture(t);await writeFile(join(f.workspace,'large.txt'),'a'.repeat(taskReadLimits.fileBytes+1));await rejected(f.reader.prepare(f.project,'large.txt',async()=>{}),'READ_TOO_LARGE');
 await writeFile(join(f.workspace,'large.txt'),'a'.repeat(taskReadLimits.fileBytes));const a=await approved(f,'large.txt');assert.equal((await f.store.decide(a.decision)).status,200);
 const result=f.store.get(a.task.id).steps[0].result;assert.equal(result.outcome,'truncated');assert.equal(result.content.length,8192);assert.equal(result.sourceBytes,65536);
});
test('UTF-8 truncado no corta caracteres y archivo vacío es completo',async t=>{
 const f=await fixture(t);await writeFile(join(f.workspace,'unicode.txt'),'x'.repeat(8191)+'€fin');await writeFile(join(f.workspace,'empty.txt'),'');
 for(const path of ['unicode.txt','empty.txt']){const binding=await f.reader.prepare(f.project,path,async()=>{}),r=await f.reader.read(f.project,path,binding,async()=>{});assert(validTaskReadResult(r));assert(!r.content.includes('\ufffd'));assert.equal(r.returnedBytes,path==='empty.txt'?0:8191);}
});
for(const bytes of [Buffer.from([0]),Buffer.from([255]),Buffer.from('text\x1b[0m')])test('contenido binario/control se rechaza '+bytes.toString('hex'),async t=>{
 const f=await fixture(t);await writeFile(join(f.workspace,'binary.txt'),bytes);const binding=await f.reader.prepare(f.project,'binary.txt',async()=>{});await rejected(f.reader.read(f.project,'binary.txt',binding,async()=>{}),'READ_BINARY');
});
test('contenido sensible no se devuelve ni se conserva como resultado',async t=>{
 const f=await fixture(t);await writeFile(join(f.workspace,'sensitive.md'),'-----BEGIN PRIVATE KEY-----\nSYNTHETIC_NOT_A_REAL_KEY');const a=await approved(f,'sensitive.md');assert.equal((await f.store.decide(a.decision)).status,422);const task=f.store.get(a.task.id);assert.equal(task.steps[0].errorCode,'READ_SENSITIVE');assert.equal(task.steps[0].result,null);assert(!JSON.stringify(task).includes('BEGIN PRIVATE'));
});
test('archivo cambiado después de aprobar exige nueva aprobación y reintento',async t=>{
 const f=await fixture(t),a=await approved(f);await writeFile(f.path,'export const changed = true;\n');assert.equal((await f.store.decide(a.decision)).status,422);
 let task=f.store.get(a.task.id);assert.equal(task.steps[0].errorCode,'READ_CHANGED');assert.equal(task.steps[0].result,null);
 task=await f.store.control(task.id,{command:'retry',version:task.version});const pending=await f.store.control(task.id,{command:'request_step',version:task.version});assert.notEqual(pending.approvalId,a.pending.approvalId);assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,200);
 assert.equal((await f.store.decide(a.decision)).status,409);
});
test('identidad del workspace alterada y proyecto ausente impiden lectura',async t=>{
 const f=await fixture(t),a=await approved(f);f.setProject({...f.project,id:'b'.repeat(64)});assert.equal((await f.store.decide(a.decision)).status,422);assert.equal(f.store.get(a.task.id).steps[0].result,null);f.setProject(null);await rejected(f.reader.prepare(f.project,'src/example.js',async()=>{}),'READ_UNAVAILABLE');
});
test('aprobaciones no pueden ampliarse a otra tarea, archivo o proyecto',async t=>{
 const f=await fixture(t),a=await approved(f);await writeFile(join(f.workspace,'empty.txt'),'other');const b=await approved(f,'empty.txt');
 assert.equal((await f.store.decide({...a.decision,path:'empty.txt',taskId:b.task.id})).status,400);
 assert.equal(f.store.get(b.task.id).steps[0].result,null);assert.equal((await f.store.decide(a.decision)).status,200);assert.equal(f.store.get(b.task.id).completedSteps,0);
});
test('cancelación previa y aprobación duplicada no repiten lecturas',async t=>{
 const f=await fixture(t),a=await approved(f);await f.store.control(a.task.id,{command:'cancel',version:a.pending.version});assert.equal((await f.store.decide(a.decision)).status,409);
 const b=await approved(f);const outcomes=await Promise.all([f.store.decide(b.decision),f.store.decide(b.decision)]);assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);assert.equal(f.store.get(b.task.id).steps[0].attempts,1);
});
test('cancelación durante lectura no publica el resultado',async t=>{
 const f=await fixture(t);const reader=createTaskFileReader({getProject:async()=>f.project,git:f.git});let release,started;
 const entered=new Promise(resolve=>{started=resolve;});
 const store=createTaskStore({getActiveProject:async()=>({...f.project,state:'known',canContinue:true}),fileReader:{prepare:reader.prepare,read:async(...args)=>{started();await new Promise(resolve=>{release=resolve;});return reader.read(...args);}}});
 const task=await store.create(plan('src/example.js'));const pending=await store.control(task.id,{command:'request_step',version:task.version});const running=store.decide({actionId:pending.approvalId,decision:'approve_once'});await entered;
 await store.control(task.id,{command:'cancel',version:store.get(task.id).version});release();await running;assert.equal(store.get(task.id).state,'cancelled');assert.equal(store.get(task.id).steps[0].result,null);
});
test('sesión revocada durante E/S y errores privados se sanitizan',async t=>{
 const f=await fixture(t),binding=await f.reader.prepare(f.project,'src/example.js',async()=>{});let calls=0;
 await assert.rejects(f.reader.read(f.project,'src/example.js',binding,async()=>{if(++calls===4)throw Object.assign(Error('PRIVATE_TOKEN'),{status:401});}),e=>e.status===401);
 const broken=createTaskFileReader({getProject:async()=>{throw Error('/private/SECRET');},git:f.git});await assert.rejects(broken.prepare(f.project,'src/example.js',async()=>{}),e=>{assert.equal(taskReadError(e).code,'READ_TEMPORARY');assert(!e.message.includes('SECRET'));return true;});
});

test('archivo sustituido y workspace reemplazado tras preparación se rechazan',async t=>{
 const f=await fixture(t),binding=await f.reader.prepare(f.project,'src/example.js',async()=>{});
 await rename(f.path,f.path+'.old');await writeFile(f.path,'same path, different inode');
 await rejected(f.reader.read(f.project,'src/example.js',binding,async()=>{}),'READ_CHANGED');
 await rename(f.workspace,join(f.directory,'previous'));await mkdir(f.workspace);
 await rejected(f.reader.prepare(f.project,'src/example.js',async()=>{}),'READ_CHANGED');
});
test('escritura concurrente durante la lectura no conserva un resultado parcial',async t=>{
 const f=await fixture(t),binding=await f.reader.prepare(f.project,'src/example.js',async()=>{});let calls=0;
 await assert.rejects(f.reader.read(f.project,'src/example.js',binding,async()=>{if(++calls===5)await writeFile(f.path,'modified while reading');}));
});
test('lock compartido con activación y propuestas impide lecturas incompatibles',async t=>{
 const f=await fixture(t);const {createWorkspaceLocks}=await import('./proposal-store.js');const locks=createWorkspaceLocks();
 const reader=createTaskFileReader({getProject:async()=>f.project,git:f.git,locks});
 const exclusive=locks.acquireExclusive();await rejected(reader.prepare(f.project,'src/example.js',async()=>{}),'READ_TEMPORARY');exclusive();
 const binding=await reader.prepare(f.project,'src/example.js',async()=>{});let release,entered;
 const started=new Promise(resolve=>{entered=resolve;});let checks=0;
 const running=reader.read(f.project,'src/example.js',binding,async()=>{if(++checks===3){entered();await new Promise(resolve=>{release=resolve;});}});
 await started;assert.equal(locks.acquireExclusive(),undefined);await rejected(reader.prepare(f.project,'src/example.js',async()=>{}),'READ_TEMPORARY');release();await running;
 const reopened=locks.acquireExclusive();assert.equal(typeof reopened,'function');reopened();
});
test('aprobación de lectura vencida no abre el archivo y referencias preservan truncamiento',async t=>{
 const f=await fixture(t);await writeFile(join(f.workspace,'large.txt'),'x'.repeat(9000));let time=0;
 const store=createTaskStore({getActiveProject:async()=>({...f.project,state:'known',canContinue:true}),fileReader:f.reader,now:()=>time});
 let task=await store.create(plan('large.txt'));let pending=await store.control(task.id,{command:'request_step',version:task.version});time=300000;
 assert.equal((await store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,409);task=store.get(task.id);assert.equal(task.steps[0].result,null);
 task=await store.control(task.id,{command:'resume',version:task.version});pending=await store.control(task.id,{command:'request_step',version:task.version});
 await store.decide({actionId:pending.approvalId,decision:'approve_once'});task=store.get(task.id);pending=await store.control(task.id,{command:'request_step',version:task.version});
 await store.decide({actionId:pending.approvalId,decision:'approve_once'});task=store.get(task.id);assert.equal(task.steps[1].result.sourceOutcome,'truncated');assert.equal(task.steps[1].result.characters,8192);
});

test('lector no admite bindings inventados, de otro lector ni reutilizados',async t=>{
 const f=await fixture(t);await rejected(f.reader.read(f.project,'src/example.js',null,async()=>{}),'READ_REJECTED');
 const binding=await f.reader.prepare(f.project,'src/example.js',async()=>{});
 await rejected(f.reader.read(f.project,'src/example.js',structuredClone(binding),async()=>{}),'READ_REJECTED');
 await f.reader.read(f.project,'src/example.js',binding,async()=>{});
 await rejected(f.reader.read(f.project,'src/example.js',binding,async()=>{}),'READ_REJECTED');
});

test('compatibilidad del lector compartido anterior sin pinOnly',async t=>{
 const f=await fixture(t);const {readSelectedTextFiles}=await import('./change-proposal.js');
 const result=await readSelectedTextFiles(f.workspace,['src/example.js'],Date.now()+10000,f.git);
 assert.deepEqual(result,[{path:'src/example.js',content:'export const value = 42;\n'}]);
});
