import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProjectContext, reconcileProjectContext, projectContextLabel } from './project-context.js';
const known = { state:'known',id:'a'.repeat(64),name:'Proyecto A',activeId:'a'.repeat(64),activeName:'Proyecto A',canContinue:true };
test('contexto conocido igual permite continuar sin exponer rutas',()=>{
  assert.deepEqual(normalizeProjectContext(known),known);
  assert.equal(projectContextLabel(known),'Proyecto: Proyecto A');
});
test('legacy, desconocido y no disponible son de solo lectura',()=>{
  for(const state of ['legacy','unknown','unavailable']) {
    const context={...known,state,canContinue:false};
    assert.equal(normalizeProjectContext(context).canContinue,false);
    assert(projectContextLabel(context).includes('solo lectura'));
  }
  assert.equal(normalizeProjectContext(undefined).state,'unknown');
});
test('metadatos manipulados o rutas privadas no se aceptan como contexto público',()=>{
  for(const changes of [{name:'/private/root'},{name:'x\nSECRET'},{id:'client-id'},{state:'known',activeId:'b'.repeat(64)},{state:'different',canContinue:true},{state:'fake'}]) {
    const result=normalizeProjectContext({...known,...changes});
    assert.equal(result.state,'unknown');assert.equal(result.canContinue,false);
  }
});
test('cambio activo detecta diferencia; ausencia de verificación nunca habilita envío',()=>{
  const b={...known,id:'b'.repeat(64),activeId:'b'.repeat(64),name:'B',activeName:'B'};
  assert.equal(reconcileProjectContext(known,b).state,'different');
  assert.equal(reconcileProjectContext(known,b).canContinue,false);
  assert.equal(reconcileProjectContext(known,null).canContinue,false);
  assert.equal(reconcileProjectContext(known,known).canContinue,true);
  assert.equal(reconcileProjectContext({...known,state:'unavailable',canContinue:false},known).canContinue,false);
});
test('la conciliación no muta los metadatos ni las etiquetas inventan una asociación',()=>{
  const value=Object.freeze({...known});const before=JSON.stringify(value);
  reconcileProjectContext(value,null);assert.equal(JSON.stringify(value),before);
  assert(!projectContextLabel(undefined).includes('Proyecto A'));
});
