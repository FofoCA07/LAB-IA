import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createSyntaxAnalyzer } from './task-syntax.js';
import { syntaxLimits, validSyntaxReport } from '../shared/task-syntax-contract.js';
const input = (content,language='javascript',path='example.js')=>({content,language,path,deadline:Date.now()+10000,check:()=>{}});
for(const [name,content] of [['simple','const x = 1;'],['vacío',''],['UTF-8','const saludo = "こんにちは á";'],['saltos','export const x = 1;\r\n\n'],['import sin resolución','import absent from "package-that-does-not-exist";'],['bucle no ejecutado','while(true) {}']])test('parser real válido '+name,async()=>{
 const r=await createSyntaxAnalyzer()(input(content));assert.equal(r.status,'VALID');assert(validSyntaxReport(r));assert.equal(r.parserVersion,'11.2.0');assert.equal(r.diagnostics.length,0);
});
for(const [name,content]of[['llave','function x(){'],['comillas','const x = "unfinished'],['posición','const x=1;\nconst y = ;'],['errores múltiples','const x = ;\nconst y = ;'],['HTML como JS','<script>window.pwned=true</script>']])test('sintaxis inválida '+name,async()=>{
 const r=await createSyntaxAnalyzer()(input(content));assert.equal(r.status,'INVALID');assert(validSyntaxReport(r));assert.equal(r.diagnostics.length,1);assert(r.diagnostics[0].line>=1);assert(r.diagnostics[0].column>=1);assert(!JSON.stringify(r).includes('unfinished'));
});
test('JSX real con opciones fijas; CommonJS con retorno global permitido',async()=>{
 for(const args of [input('export const e = <img src="http://localhost:3001/never"/>;','jsx','example.jsx'),input('return require("nonexistent");','javascript','example.cjs')])assert.equal((await createSyntaxAnalyzer()(args)).status,'VALID');
});
for(const [language,path]of[['typescript','example.ts'],['python','example.py'],['java','Example.java'],['text','example.txt'],['javascript','example.jsx'],['jsx','example.js']])test('UNSUPPORTED, no falso PASS '+language+' '+path,async()=>{
 const r=await createSyntaxAnalyzer({makeWorker:()=>assert.fail('must not start parser')})(input('anything',language,path));assert.equal(r.status,'UNSUPPORTED');assert(validSyntaxReport(r));assert.equal(r.parser,null);
});
for(const value of ['x'.repeat(syntaxLimits.bytes+1),'\0','\ud800'])test('límite de contenido y codificación '+value.length,async()=>{
 await assert.rejects(createSyntaxAnalyzer({makeWorker:()=>assert.fail('must not start')})(input(value)));
});
test('propuesta peligrosa se parsea pero no escribe, importa ni ejecuta',async t=>{
 const dir=await mkdtemp('/tmp/lab-parser-test-');t.after(()=>rm(dir,{recursive:true,force:true}));const sentinel=dir+'/SHOULD_NOT_EXIST';
 const code=`import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(sentinel)},'EXECUTED'); process.exit(77); globalThis.pwned=true;`;
 const r=await createSyntaxAnalyzer()(input(code));assert.equal(r.status,'VALID');await assert.rejects(stat(sentinel),{code:'ENOENT'});assert.equal(globalThis.pwned,undefined);
});
async function fixtureWorker(t,code,observe=()=>{}){
 const dir=await mkdtemp('/tmp/lab-parser-worker-');t.after(()=>rm(dir,{recursive:true,force:true}));const path=dir+'/fixture.mjs';await writeFile(path,code);
 return options=>{assert.deepEqual(options.execArgv,[]);assert.deepEqual(options.env,{});assert.equal(options.resourceLimits.maxOldGenerationSizeMb,32);const worker=new Worker(pathToFileURL(path),options);observe(worker);return worker;};
}
test('parser bloqueado: se espera terminación real del worker, no solo timeout',async t=>{
 let worker;const makeWorker=await fixtureWorker(t,"import {parentPort} from 'node:worker_threads'; parentPort.postMessage({status:'VALID',version:'11.2.0'}); while(true) {}",w=>{worker=w;});
 const r=await createSyntaxAnalyzer({makeWorker})({...input('const x=1;'),deadline:Date.now()+200});assert.equal(r.status,'ERROR');assert.equal(r.diagnostics[0].code,'PARSER_TIMEOUT');assert.equal(worker.threadId,-1);assert(validSyntaxReport(r));
});
test('cancelación detiene worker antes de devolver y no produce VALID',async t=>{
 let worker,calls=0;const makeWorker=await fixtureWorker(t,'while(true){}',w=>{worker=w;});
 await assert.rejects(createSyntaxAnalyzer({makeWorker})({...input('const x=1;'),check:()=>{if(++calls>1)throw Object.assign(Error(),{status:409});}}),{status:409});assert.equal(worker.threadId,-1);
});
test('sesión expirada antes de comenzar no crea worker',async()=>{
 await assert.rejects(createSyntaxAnalyzer({makeWorker:()=>assert.fail('not authorized')})({...input(''),check:()=>{throw Object.assign(Error(),{status:401});}}),{status:401});
});
for(const [name,code,expected]of[
 ['error interno',"import {parentPort} from 'node:worker_threads';parentPort.postMessage({status:'ERROR',version:'11.2.0'});parentPort.close();",'ERROR'],
 ['posición ausente',"import {parentPort} from 'node:worker_threads';parentPort.postMessage({status:'INVALID',version:'11.2.0'});parentPort.close();",'INVALID'],
 ['posición manipulada',"import {parentPort} from 'node:worker_threads';parentPort.postMessage({status:'INVALID',version:'11.2.0',line:'/secret/path',column:999999});parentPort.close();",'INVALID'],
 ['sin evidencia',"import {parentPort} from 'node:worker_threads';parentPort.close();",'ERROR'],
 ['protocolo privado',"import {parentPort} from 'node:worker_threads';parentPort.postMessage({status:'INVALID',version:'11.2.0',message:'PRIVATE_SOURCE'});parentPort.close();",'ERROR'],
 ['mensajes duplicados',"import {parentPort} from 'node:worker_threads';for(let i=0;i<10;i++)parentPort.postMessage({status:'INVALID',version:'11.2.0'});parentPort.close();",'ERROR'],
 ['módulo ausente',"import '/DOES_NOT_EXIST_PRIVATE';",'ERROR'],
 ['salida excesiva',"import {parentPort} from 'node:worker_threads';process.stdout.write('x'.repeat(10000));setTimeout(()=>parentPort.close(),100);",'ERROR'],
])test('fallo y sanitización '+name,async t=>{
 const makeWorker=await fixtureWorker(t,code);const r=await createSyntaxAnalyzer({makeWorker})(input('private code'));
 assert.equal(r.status,expected);assert(validSyntaxReport(r));assert.equal(r.diagnostics.length,1);assert(!JSON.stringify(r).includes('PRIVATE'));assert(!JSON.stringify(r).includes('/secret'));
});
test('fallo de constructor y plazo agotado son ERROR, nunca VALID',async()=>{
 const analyzer=createSyntaxAnalyzer({makeWorker:()=>{throw Error('private');}});assert.equal((await analyzer(input(''))).status,'ERROR');assert.equal((await analyzer({...input(''),deadline:Date.now()-1})).diagnostics[0].code,'PARSER_TIMEOUT');
});
