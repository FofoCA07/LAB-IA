import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createTaskFileReader } from './task-file-reader.js';
import { createTaskStore, validateTaskPlan } from './task-store.js';
import { createTaskCopyValidator, taskCopyError } from './task-copy-validator.js';
import { parseTaskList, explicitTaskPlan, taskApprovalDescription, canRetryTask } from '../src/task-plan.js';
import { validTaskValidation } from '../shared/task-validation-contract.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const input = (content='export const value = 2;\n') => ({objective:'Validación aislada',steps:[
 {action:'read_file',params:{path:'example.js'}}, {action:'prepare_proposal',params:{sourceStep:1,proposedContent:content}},
 {action:'validate_proposal',params:{proposalStep:2}}]});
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

test('copia real: original intacto, hashes, permisos, un archivo y limpieza antes de publicación',async t=>{
 const f=await fixture(t),task=await proposed(f);let inspected=0;
 f.hook(async(event,directory)=>{if(event==='write'){const info=await fs.stat(directory);assert.equal(info.mode&0o777,0o700);const entries=await fs.readdir(directory);assert.deepEqual(entries,['candidate']);const file=await fs.lstat(join(directory,'candidate'));assert(file.isFile());assert.equal(file.nlink,1);assert.equal(file.mode&0o777,0o600);await unchanged(f);inspected++;}});
 const pending=await request(f,task.id),action=f.store.listActions().actions.at(-1);
 assert(action.resources.join().includes(task.steps[1].result.proposalId));assert(action.resources.join().includes('sin ejecución'));
 assert(taskApprovalDescription(pending).includes('Escribe únicamente una copia temporal'));
 assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,200);
 const result=f.store.get(task.id),v=result.steps[2].result;assert(validTaskValidation(v));assert.equal(v.originalHash,hash(f.original));assert.equal(v.resultHash,hash('export const value = 2;\n'));assert.equal(v.copyBytes,24);assert.equal(v.functionalTests,false);assert.equal(v.proposalId,result.steps[1].result.proposalId);assert.equal(result.state,'completed');assert(inspected>=2);
 assert.equal(parseTaskList({tasks:[result],volatile:true}).length,1);assert(!JSON.stringify(result).includes('/tmp/'));await unchanged(f);await cleaned(f);
 assert.deepEqual(f.writes.map(b=>b.toString()),[f.original,'export const value = 2;\n']);
});
for(const content of ['', 'export const value = 1;\n','const saludo="こんにちは €";\n','<script>globalThis.pwned=true</script>'])test('validar datos literales sin ejecutar '+JSON.stringify(content),async t=>{
 const f=await fixture(t),task=await proposed(f,content);assert.equal((await execute(f,task.id)).status,200);assert.equal(f.store.get(task.id).steps[2].result.resultHash,hash(content));assert.equal(globalThis.pwned,undefined);await unchanged(f);await cleaned(f);
});
for(const [name,modify] of [
 ['sin propuesta',p=>{p.steps[2].params.proposalStep=1;}], ['futura',p=>{p.steps[2].params.proposalStep=3;}],
 ['otra tarea',p=>{p.steps[2].params.taskId=randomUUID();}], ['ID arbitrario',p=>{p.steps[2].params.proposalId=randomUUID();}],
 ['ruta absoluta',p=>{p.steps[2].params.path='/etc/passwd';}], ['traversal',p=>{p.steps[2].params.path='../outside.js';}],
 ['duplicada',p=>{p.steps.push(structuredClone(p.steps[2]));}],
])test('contrato cerrado rechaza '+name,()=>{const p=input();modify(p);assert.throws(()=>validateTaskPlan(p));});
for(const kind of ['modified','missing','symlink','hardlink','permissions','directory','project','unavailable'])test('snapshot rechazado '+kind,async t=>{
 const f=await fixture(t),task=await proposed(f);
 if(kind==='modified')await fs.writeFile(f.path,'modified externally');
 if(kind==='missing')await fs.unlink(f.path);
 if(kind==='symlink'){await fs.rename(f.path,f.path+'.old');await fs.symlink(f.path+'.old',f.path);}
 if(kind==='hardlink')await fs.link(f.path,f.path+'.link');
 if(kind==='permissions')await fs.chmod(f.path,0o000);
 if(kind==='directory'){await fs.unlink(f.path);await fs.mkdir(f.path);}
 if(kind==='project')f.setProject({...f.project,id:'b'.repeat(64)});
 if(kind==='unavailable')f.setProject(null);
 const pending=await request(f,task.id).catch(()=>null);if(pending)assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,422);
 assert.equal(f.store.get(task.id).steps[2].result,null);assert.equal(f.directories.length,0);
 if(kind==='permissions')await fs.chmod(f.path,0o600);
 if(['symlink','hardlink','permissions','project','unavailable'].includes(kind))await unchanged(f);
});
for(const kind of ['hash','identity','patch','rejected','forged_source'])test('evidencia manipulada '+kind,async t=>{
 const f=await fixture(t),task=await proposed(f);const binding=await f.reader.prepare(f.project,'example.js',async()=>{}),source=await f.reader.read(f.project,'example.js',binding,async()=>{}),proposal=structuredClone(task.steps[1].result);
 if(kind==='hash')proposal.originalHash='a'.repeat(64);if(kind==='identity')proposal.fileIdentity='b'.repeat(64);if(kind==='patch')proposal.patch='forged';if(kind==='rejected')proposal.state='rejected';
 const validate=createTaskCopyValidator({reader:f.reader,io:f.io});await assert.rejects(validate({taskId:task.id,stepId:task.steps[2].id,project:f.project,proposalStep:2,proposal,source:kind==='forged_source'?structuredClone(source):source,version:task.version,check:async()=>{}}));
 await unchanged(f);await cleaned(f);
});
for(const command of ['pause','cancel'])test(command+' durante escritura descarta resultado y limpia',async t=>{
 const f=await fixture(t),task=await proposed(f);let acted=false;
 f.hook(async event=>{if(event==='write'&&!acted){acted=true;const current=f.store.get(task.id);await f.store.control(task.id,{command,version:current.version});}});
 assert.equal((await execute(f,task.id)).status,422);const current=f.store.get(task.id);assert.equal(current.steps[2].result,null);assert.equal(current.state,command==='pause'?'paused':'cancelled');await unchanged(f);await cleaned(f);
});
test('cancelación previa, expiración y aprobación duplicada no crean copias',async t=>{
 const f=await fixture(t),task=await proposed(f),pending=await request(f,task.id);f.expire();assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,409);assert.equal(f.directories.length,0);
 const current=f.store.get(task.id);await f.store.control(task.id,{command:'cancel',version:current.version});await assert.rejects(request(f,task.id));await unchanged(f);
});
test('concurrencia y repetición: una aprobación, una copia, sin reejecución',async t=>{
 const f=await fixture(t),task=await proposed(f),pending=await request(f,task.id),body={actionId:pending.approvalId,decision:'approve_once'};
 assert.deepEqual((await Promise.all([f.store.decide(body),f.store.decide(body)])).map(r=>r.status).sort(),[200,409]);assert.equal(f.directories.length,1);
 assert.equal((await f.store.decide(body)).status,409);await assert.rejects(request(f,task.id));await unchanged(f);await cleaned(f);
});
test('error de escritura sanitizado, cleanup y reintento con directorio nuevo',async t=>{
 const f=await fixture(t),task=await proposed(f);let fail=true;f.hook(event=>{if(event==='write'&&fail)throw Error('PRIVATE_ERROR /secret/path');});
 assert.equal((await execute(f,task.id)).status,422);let current=f.store.get(task.id);assert.equal(current.steps[2].errorCode,'COPY_FAILED');assert(!JSON.stringify(current).includes('PRIVATE_ERROR'));await cleaned(f);await unchanged(f);
 fail=false;await f.store.control(task.id,{command:'retry',version:current.version});assert.equal((await execute(f,task.id)).status,200);assert.equal(new Set(f.directories).size,2);await cleaned(f);await unchanged(f);
});
test('mutación del original durante la copia bloquea publicación',async t=>{
 const f=await fixture(t),task=await proposed(f);let changed=false;f.hook(async event=>{if(event==='write'&&!changed){changed=true;await fs.writeFile(f.path,'external change');}});
 assert.equal((await execute(f,task.id)).status,422);assert.equal(f.store.get(task.id).steps[2].result,null);assert.equal(await fs.readFile(f.path,'utf8'),'external change');await cleaned(f);
});
test('copia sustituida por symlink no toca su destino y se limpia',async t=>{
 const f=await fixture(t),task=await proposed(f);let swapped=false;f.hook(async(event,directory)=>{if(event==='write'&&!swapped){swapped=true;await fs.unlink(join(directory,'candidate'));await fs.symlink(f.path,join(directory,'candidate'));}});
 assert.equal((await execute(f,task.id)).status,422);await unchanged(f);await cleaned(f);
});
test('contenido alterado en copia no pasa la comparación de bytes',async t=>{
 let writes=0;const f=await fixture(t,{io:{open:async(...args)=>{
  const file=await fs.open(...args);return new Proxy(file,{get(target,key){if(key==='write')return async(buffer,offset,length,position)=>{writes++;return target.write(Buffer.alloc(buffer.length,120),offset,length,position);};const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
 }}});const task=await proposed(f);assert.equal((await execute(f,task.id)).status,422);assert(writes>0);await unchanged(f);await cleaned(f);
});
test('fallo de limpieza nunca se publica como éxito',async t=>{
 const f=await fixture(t,{io:{rmdir:async()=>{throw Error('EACCES PRIVATE');}}}),task=await proposed(f);
 assert.equal((await execute(f,task.id)).status,422);const current=f.store.get(task.id);assert.equal(current.steps[2].errorCode,'COPY_CLEANUP');assert.equal(current.steps[2].result,null);await unchanged(f);
 for(const d of f.directories)assert.deepEqual(await fs.readdir(d),[]); // Test teardown removes only these own fixtures.
});
test('rechazar propuesta invalida autorización de validación pendiente',async t=>{
 const f=await fixture(t),task=await proposed(f),pending=await request(f,task.id);
 await f.store.control(task.id,{command:'reject_proposal',version:pending.version,stepId:task.steps[1].id});assert.equal((await f.store.decide({actionId:pending.approvalId,decision:'approve_once'})).status,409);await assert.rejects(request(f,task.id));assert.equal(f.directories.length,0);await unchanged(f);
});
test('cliente valida referencias y evidencia sin aceptar éxito funcional ficticio',async t=>{
 const f=await fixture(t),task=await proposed(f);assert.equal((await execute(f,task.id)).status,200);const value=f.store.get(task.id);
 for(const change of [v=>{v.functionalTests=true;},v=>{v.proposalId=randomUUID();},v=>{v.originalUnchanged=false;},v=>{v.cleanup='pending';}]){const clone=structuredClone(value);change(clone.steps[2].result);assert.throws(()=>parseTaskList({tasks:[clone],volatile:true}));}
 assert.deepEqual(validateTaskPlan(explicitTaskPlan('UI',['read_file','prepare_proposal','validate_proposal'],'',[{path:'example.js'},{sourceStep:1,proposedContent:'new'},{proposalStep:2}])).steps,input('new').steps);await unchanged(f);await cleaned(f);
});
test('errores desconocidos no exponen mensajes internos',()=>{assert.deepEqual(taskCopyError(Error('secret')), {code:'COPY_FAILED',message:'Validación fallida. No se pudo verificar la copia temporal.'});});

test('fallo al crear temporal no escribe ni toca el original',async t=>{
 const f=await fixture(t,{io:{mkdtemp:async()=>{throw Error('EACCES /private');}}}),task=await proposed(f);
 assert.equal((await execute(f,task.id)).status,422);assert.equal(f.store.get(task.id).steps[2].errorCode,'COPY_FAILED');await unchanged(f);
});
test('hardlink preexistente en el temporal no se abre para escritura',async t=>{
 const f=await fixture(t),task=await proposed(f);f.hook(async(event,directory)=>{if(event==='created')await fs.link(f.path,join(directory,'candidate'));});
 assert.equal((await execute(f,task.id)).status,422);assert.equal(f.writes.length,0);await unchanged(f);await cleaned(f);
});
test('original cambiado durante limpieza no se publica como vigente',async t=>{
 let f;f=await fixture(t,{io:{rmdir:async path=>{await fs.rmdir(path);await fs.writeFile(f.path,'external mutation after cleanup');}}});const task=await proposed(f);
 assert.equal((await execute(f,task.id)).status,422);assert.equal(f.store.get(task.id).steps[2].result,null);await cleaned(f);
});
test('plazo agotado durante escritura limpia y no publica',async t=>{
 const f=await fixture(t),task=await proposed(f),base=Date.now();let acted=false;
 f.hook(event=>{if(event==='write'&&!acted){acted=true;t.mock.method(Date,'now',()=>base+20000);}});
 assert.equal((await execute(f,task.id)).status,422);assert.equal(f.store.get(task.id).steps[2].result,null);await unchanged(f);await cleaned(f);
});

test('límite de dos copias simultáneas con lectores reales independientes', {timeout:10000}, async t=>{
 const fixtures=[];for(let i=0;i<3;i++)fixtures.push(await fixture(t));
 const argumentsList=[];
 for(const f of fixtures){const task=await proposed(f),binding=await f.reader.prepare(f.project,'example.js',async()=>{}),source=await f.reader.read(f.project,'example.js',binding,async()=>{});argumentsList.push({taskId:task.id,stepId:task.steps[2].id,project:f.project,proposalStep:2,proposal:task.steps[1].result,source,version:task.version,check:async()=>{}});}
 let entered=0,release,ready;const barrier=new Promise(resolve=>{release=resolve;}),waiting=new Promise(resolve=>{ready=resolve;});
 fixtures[0].hook(async event=>{if(event==='write'&&entered<2){entered++;if(entered===2)ready();await barrier;}});
 const validator=createTaskCopyValidator({io:fixtures[0].io,reader:{verifySnapshot:(project,source,check)=>fixtures.find(f=>f.project.id===project.id).reader.verifySnapshot(project,source,check)}});
 const running=[validator(argumentsList[0]),validator(argumentsList[1])];
 try{await waiting;await assert.rejects(validator(argumentsList[2]),error=>taskCopyError(error).code==='COPY_BUSY');}
 finally{release();}
 const results=await Promise.all(running);assert(results.every(v=>v.cleanup==='completed'));for(const f of fixtures)await unchanged(f);await cleaned(fixtures[0]);
});

test('FIFO sustituido después de proponer se rechaza sin abrirlo para E/S',async t=>{
 const f=await fixture(t),task=await proposed(f);await fs.rename(f.path,f.path+'.original');
 execFileSync('mkfifo',[f.path],{shell:false});
 assert.equal((await execute(f,task.id)).status,422);assert.equal(f.store.get(task.id).steps[2].result,null);assert.equal(f.directories.length,0);assert.equal(await fs.readFile(f.path+'.original','utf8'),f.original);
});

for(const command of ['pause','cancel'])test('fallo de cleanup durante '+command+' no se oculta ni permite reintento',async t=>{
 const f=await fixture(t,{io:{rmdir:async()=>{throw Error('cleanup failed');}}}),task=await proposed(f);let stopped=false;
 f.hook(async event=>{if(event==='write'&&!stopped){stopped=true;const current=f.store.get(task.id);await f.store.control(task.id,{command,version:current.version});}});
 assert.equal((await execute(f,task.id)).status,422);const current=f.store.get(task.id);
 assert.equal(current.state,'failed');assert.equal(current.steps[2].errorCode,'COPY_CLEANUP');assert.equal(current.history.at(-1).event,'copy_cleanup_failed');assert.equal(canRetryTask(current),false);
 await assert.rejects(f.store.control(task.id,{command:'retry',version:current.version}));await unchanged(f);
 // Another task cannot create further copies while cleanup is uncertain.
 f.hook(async()=>{});const other=await proposed(f),before=f.directories.length;
 assert.equal((await execute(f,other.id)).status,422);assert.equal(f.directories.length,before);assert.equal(f.store.get(other.id).steps[2].errorCode,'COPY_CLEANUP');
});
