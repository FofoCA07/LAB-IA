import test from 'node:test';
import assert from 'node:assert/strict';
import { hasDraft, createDraftNavigation } from './draft-navigation.js';

const settle = () => new Promise(resolve => queueMicrotask(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('borrador: vacío, espacios y contenido significativo sin modificar texto', () => {
  for (const value of ['', '  \n\t', null, undefined]) assert.equal(hasDraft(value), false);
  assert.equal(hasDraft('  mensaje\n '), true);
});

for (const kind of ['nueva conversación', 'cambio de agente', 'apertura de Historial', 'activación de workspace']) {
  test(`${kind}: cancelar conserva borrador y contexto; confirmar ejecuta una sola acción`, async () => {
    const navigation = createDraftNavigation();
    let context = { draft: '  texto completo\n', conversation: 1, agent: 'reviewer' };
    const initial = { ...context };
    let calls = 0;
    const action = () => { calls++; context = { draft: '', conversation: 2, agent: 'profesor' }; };
    assert(navigation.request(action, { draft: context.draft }));
    assert.equal(navigation.getSnapshot().phase, 'confirming');
    assert.equal(calls, 0);
    assert(navigation.cancel());
    assert.deepEqual(context, initial);
    assert.equal(navigation.confirm(), false);
    assert(navigation.request(action, { draft: context.draft }));
    assert(navigation.confirm());
    assert.equal(navigation.confirm(), false);
    await settle();
    assert.equal(calls, 1);
    assert.equal(context.draft, '');
  });
}

test('sin borrador significativo no solicita confirmación', async () => {
  const navigation = createDraftNavigation();
  let calls = 0;
  navigation.request(() => calls++, { draft: ' \n ' });
  await settle();
  assert.equal(calls, 1);
  assert.equal(navigation.getSnapshot().phase, 'idle');
});

test('varias solicitudes no reemplazan ni ejecutan la intención pendiente', async () => {
  const navigation = createDraftNavigation();
  const calls = [];
  navigation.request(() => calls.push('primera'), { draft: 'texto' });
  assert.equal(navigation.request(() => calls.push('segunda')), false);
  navigation.confirm();
  assert.equal(navigation.request(() => calls.push('tercera')), false);
  await settle();
  assert.deepEqual(calls, ['primera']);
});

test('la exclusión dura hasta terminar la navegación asíncrona', async () => {
  const navigation = createDraftNavigation();
  const wait = deferred();
  navigation.request(() => wait.promise);
  assert.equal(navigation.getSnapshot().phase, 'running');
  assert.equal(navigation.request(() => assert.fail()), false);
  wait.resolve(); await settle();
  assert.equal(navigation.getSnapshot().phase, 'idle');
});

test('ocupado impide admisión y confirmación obsoleta', async () => {
  const navigation = createDraftNavigation();
  let calls = 0;
  assert.equal(navigation.request(() => calls++, { busy: true, draft: 'texto' }), false);
  navigation.request(() => calls++, { draft: 'texto' });
  assert.equal(navigation.confirm({ busy: true }), false);
  assert.equal(calls, 0);
  navigation.cancel(); await settle();
});

test('fallo asíncrono observable; no borra el contexto ni reintenta', async () => {
  const navigation = createDraftNavigation();
  const context = { draft: 'privado', conversation: 1 };
  navigation.request(async () => { throw Error('no publicar detalles'); }, { draft: context.draft });
  navigation.confirm(); await settle();
  assert.deepEqual(context, { draft: 'privado', conversation: 1 });
  assert.deepEqual(navigation.getSnapshot(), { phase: 'idle', failed: true });
});

for (const reason of ['logout', 'sesión expirada']) {
  test(`${reason}: invalidación cancela intención y no permite confirmar`, () => {
    const navigation = createDraftNavigation();
    navigation.request(() => assert.fail('intención después de cerrar sesión'), { draft: 'privado' });
    navigation.invalidate();
    assert.equal(navigation.confirm(), false);
    assert.deepEqual(navigation.getSnapshot(), { phase: 'idle', failed: false });
  });
}

test('invalidación durante apertura impide commits tardíos del contexto', async () => {
  const navigation = createDraftNavigation();
  const wait = deferred();
  let committed = false;
  navigation.request(async isCurrent => { await wait.promise; if (isCurrent()) committed = true; });
  navigation.invalidate(); wait.resolve(); await settle();
  assert.equal(committed, false);
});

test('suscripción liberada y snapshots sin contenido privado', async () => {
  const navigation = createDraftNavigation();
  let updates = 0;
  const unsubscribe = navigation.subscribe(() => updates++);
  navigation.request(() => {}, { draft: 'TEXTO_PRIVADO_SINTETICO' });
  assert(!JSON.stringify(navigation.getSnapshot()).includes('TEXTO_PRIVADO'));
  unsubscribe(); navigation.cancel(); await settle();
  assert.equal(updates, 1);
});

test('aviso de contexto requiere confirmación incluso sin borrador; cancelar no ejecuta', async () => {
  const navigation=createDraftNavigation();let calls=0;
  navigation.request(()=>calls++,{draft:'',requiresConfirmation:true});
  assert.equal(navigation.getSnapshot().phase,'confirming');assert.equal(calls,0);
  navigation.cancel();assert.equal(calls,0);
  navigation.request(()=>calls++,{requiresConfirmation:true});navigation.confirm();await settle();
  assert.equal(calls,1);
});
