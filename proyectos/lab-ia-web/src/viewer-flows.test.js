// White-box tests of the real handlers, with injected state setters and API mocks.
// They do not mount React, run the backend, or validate browser focus behavior.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeProjectContext, projectContextLabel } from './project-context.js';
import { createDraftNavigation } from './draft-navigation.js';
const source = readFileSync(new URL('./Viewer.jsx', import.meta.url), 'utf8');
function extract(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, `Handler delimiters: ${start}`);
  return source.slice(from, to).trim();
}
function compile(code, scope) {
  return new Function(...Object.keys(scope), `return (${code});`)(...Object.values(scope));
}
const project = { state: 'known', id: 'a'.repeat(64), name: 'Sintético', activeId: 'a'.repeat(64), activeName: 'Sintético', canContinue: true };
const record = { id: 22, projectContext: project, titulo: 'Sintético', agente_id: 'profesor', modelo: 'qwen3:8b', workspace: '/workspace', creada_en: '2026-12-10T12:00:00Z', actualizada_en: '2026-12-10T12:00:00Z' };
const payload = { conversation: record, messages: [{ id: 1, conversacion_id: 22, rol: 'user', contenido: 'histórico sintético', creado_en: record.creada_en }] };
const ok = data => ({ ok: true, json: async () => data });
const settle = () => new Promise(resolve => queueMicrotask(resolve));
function fixture(overrides = {}) {
  const state = { history: [record], draft: '  borrador completo\n', messages: [], conversationId: 11, activeAgentId: 'reviewer', section: 'Historial' };
  const calls = [];
  const scope = {
    requestInProgress: { current: false }, openingRequest: { current: null },
    readStatusRequest: { current: null }, displayedReadTurn: { current: null },
    activationPending: { current: false }, applyPending: { current: false },
    normalizeProjectContext, projectContextLabel, currentProject: project, activeWorkspaceLoading: false, navigation: createDraftNavigation(), pendingRead: null, agentReady: true,
    history: [record], workspaceUncertain: false, activeAgentId: 'reviewer', draft: state.draft,
    messages: [], conversationId: 11, workspacesLoading: false, workspacesError: '',
    selectedWorkspace: '/synthetic-b', workspaces: [{ path: '/synthetic-b', exists: true }],
    api: {
      privateGet: async path => { calls.push(path); return ok(path.includes('/agents/') ? { id: 'profesor', content: 'instrucciones sintéticas' } : payload); },
      privatePost: async path => { calls.push(path); return ok(path.endsWith('/respond') ? { state: 'completed', turnId: 'synthetic-turn', message: { role: 'assistant', content: 'respuesta sintética' } } : { id: 11, projectContext: project }); },
    },
    onSelectSection: section => { state.section = section; },
    loadActiveWorkspace: async () => ({ active: true, running: true, workspace: '/synthetic-b' }),
  };
  for (const name of ['OpeningId','OpenError','ReadStatusLoading','PendingRead','ReadStatusError','History','ContextNotice','ConversationId','ConversationProjectContext','ActiveAgentId','LoadedAgent','AgentLoading','AgentError','Messages','Draft','Error','IsLoading','WorkspaceActivating','ActivationError','WorkspaceUncertain','ActiveWorkspace','Infrastructure']) {
    const key = name[0].toLowerCase() + name.slice(1);
    scope['set' + name] = value => { state[key] = typeof value === 'function' ? value(state[key]) : value; };
  }
  Object.assign(scope, overrides);
  scope.validConversation = compile(extract('function validConversation(', 'function validReadAction('), {});
  scope.validProposalId = compile(extract('function validProposalId(', 'function Viewer('), {});
  scope.validReadAction = compile(extract('function validReadAction(', 'function validProposalId('), scope);
  scope.conversationTitle = compile(extract('function conversationTitle(', 'async function postConversation('), {});
  scope.postConversation = compile(extract('async function postConversation(', 'const configuration ='), {});
  scope.resetChat = compile(extract('function resetChat(', 'function newChat('), scope);
  const handlers = {
    open: compile(extract('async function openConversation(', 'function resetChat('), scope),
    newChat: compile(extract('function newChat(', 'function selectAgent('), scope),
    selectAgent: compile(extract('function selectAgent(', 'async function refreshReadStatus('), scope),
    send: compile(extract('async function sendMessage(', 'function handleMessageKeyDown('), scope),
    activate: compile(extract('async function activateSelectedWorkspace(', 'async function generateChangeProposal('), scope),
  };
  scope.openConversation = handlers.open;
  scope.requestNavigation = compile(extract('function requestNavigation(', 'function requestConversation('), scope);
  handlers.requestConversation = compile(extract('function requestConversation(', 'const cancelNavigation ='), scope);
  return { scope, state, calls, ...handlers };
}

test('handler real: cancelar apertura no llama API ni cambia conversación/agente/borrador', () => {
  const f = fixture(); const before = { ...f.state };
  f.scope.navigation.request(current => f.open(22, current), { draft: f.state.draft });
  f.scope.navigation.cancel();
  assert.deepEqual(f.state, before); assert.deepEqual(f.calls, []);
});
test('handler real: apertura validada cambia contexto y limpia borrador una vez', async () => {
  const f = fixture();
  await f.open(22, () => true);
  assert.equal(f.state.draft, ''); assert.equal(f.state.conversationId, 22);
  assert.equal(f.state.activeAgentId, 'profesor'); assert.equal(f.state.section, 'Chat');
  assert.equal(f.calls.length, 2); assert.equal(f.scope.openingRequest.current, null);
});
test('handler real: fallo de apertura conserva contexto completo', async () => {
  const f = fixture({ api: { privateGet: async () => { throw Error('fallo sintético'); } } });
  await f.open(22, () => true);
  assert.equal(f.state.draft, '  borrador completo\n'); assert.equal(f.state.conversationId, 11);
  assert.equal(f.state.activeAgentId, 'reviewer'); assert.equal(f.state.section, 'Historial');
  assert(f.state.openError); assert.equal(f.scope.openingRequest.current, null);
});
test('handler real: respuesta de otra conversación se rechaza sin descartar', async () => {
  const f = fixture(); await f.open(99, () => true);
  assert.equal(f.state.conversationId, 11); assert.equal(f.state.draft, '  borrador completo\n');
  assert.equal(f.calls.length, 1);
});
test('handler real: invalidación de la navegación impide commit de una apertura', async () => {
  const f = fixture(); await f.open(22, () => false);
  assert.equal(f.state.conversationId, 11); assert.equal(f.state.draft, '  borrador completo\n');
});
test('handlers reales: nuevo chat y cambio de agente descartan solo al ejecutarse', () => {
  const a = fixture(); a.newChat(); assert.equal(a.state.draft, ''); assert.equal(a.state.conversationId, null);
  const b = fixture(); b.selectAgent('profesor'); assert.equal(b.state.activeAgentId, 'profesor'); assert.equal(b.state.draft, '');
  const c = fixture(); c.selectAgent('reviewer'); assert.equal(c.state.draft, '  borrador completo\n');
});
test('handlers reales: una operación en curso bloquea nueva conversación y cambio de agente', () => {
  const f = fixture({ requestInProgress: { current: true } });
  f.newChat(); f.selectAgent('profesor');
  assert.equal(f.state.draft, '  borrador completo\n'); assert.equal(f.state.activeAgentId, 'reviewer');
});
test('handler real: envío guardado limpia solo el texto enviado', async () => {
  const f = fixture(); await f.send();
  assert.equal(f.state.draft, ''); assert.equal(f.state.messages.length, 2);
  assert.equal(f.calls.length, 2); assert.equal(f.scope.requestInProgress.current, false);
});
test('handler real: fallo al guardar conserva texto y no solicita respuesta', async () => {
  const f = fixture({ api: { privatePost: async () => { throw Error('sin conexión sintética'); } } });
  await f.send(); assert.equal(f.state.draft, '  borrador completo\n');
  assert.deepEqual(f.state.messages, []); assert.equal(f.scope.requestInProgress.current, false);
});
test('handler real: fallo de respuesta no restaura como borrador el mensaje ya guardado', async () => {
  const f = fixture();
  f.scope.api.privatePost = async path => { if (path.endsWith('/respond')) throw Error('sin respuesta'); return ok({ id: 11 }); };
  await f.send(); assert.equal(f.state.draft, ''); assert.equal(f.state.messages.length, 1);
});
test('regresión: texto nuevo escrito durante el guardado sobrevive', async () => {
  const f = fixture();
  f.scope.api.privatePost = async path => {
    if (path.endsWith('/messages')) f.state.draft = 'nuevo borrador privado sintético';
    return ok(path.endsWith('/respond') ? { state: 'completed', turnId: 't', message: { role: 'assistant', content: 'ok' } } : { id: 11, projectContext: project });
  };
  await f.send(); assert.equal(f.state.draft, 'nuevo borrador privado sintético');
});
test('handler real: doble envío queda bloqueado por ref antes del primer await', async () => {
  const f = fixture(); const first = f.send(); const second = f.send();
  await Promise.all([first, second]); assert.equal(f.calls.length, 2);
});
test('handler real: navegación pendiente impide enviar', async () => {
  const f = fixture(); f.scope.navigation.request(() => {}, { draft: f.state.draft });
  await f.send(); assert.deepEqual(f.calls, []); assert.equal(f.state.draft, '  borrador completo\n');
});
test('handler real: continuación de lectura pendiente impide nuevo envío', async () => {
  const f = fixture({ pendingRead: { state: 'continuing' } }); await f.send(); assert.deepEqual(f.calls, []);
});
test('handler real: workspace confirmado reinicia contexto; fallo conserva texto y bloquea envío', async () => {
  const good = fixture(); good.scope.api.privatePost = async () => ok({ success: true, workspace: '/synthetic-b' });
  await good.activate(() => true); assert.equal(good.state.draft, ''); assert.equal(good.state.workspaceUncertain, false);
  const bad = fixture(); bad.scope.api.privatePost = async () => { throw Error('sin confirmar'); };
  await bad.activate(() => true); assert.equal(bad.state.draft, '  borrador completo\n'); assert.equal(bad.state.workspaceUncertain, true);
  const blocked = fixture({ workspaceUncertain: true }); await blocked.send(); assert.deepEqual(blocked.calls, []);
});
test('integración estática: navegación entre secciones no desmonta Viewer; logout no pasa por guardia', () => {
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
  assert(app.includes('<Viewer activeSection={activeSection}'));
  assert(app.includes('hidden={activeSection === \'Acciones\' || activeSection === \'Tareas\'}'));
  assert(app.includes('onLogout={closeSession}'));
  assert(!app.includes('requestNavigation'));
  assert(app.includes("if (auth.status === 'unauthenticated')"));
  assert(source.includes('useEffect(() => () => navigation.invalidate(), [navigation])'));
});
test('integración estática: sin persistencia privada; beforeunload tiene cleanup', () => {
  for (const file of ['draft-navigation.js', 'DraftDialog.jsx']) {
    const text = readFileSync(new URL('./' + file, import.meta.url), 'utf8');
    assert(!/localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(/.test(text));
  }
  assert(source.includes("window.removeEventListener('beforeunload', warn)"));
});
test('regresión del efecto Proyectos: abortar antes del microtask evita la consulta', async () => {
  const code = extract('    async function refresh() {', '    return () => controller.abort();');
  let calls = 0;
  for (const aborted of [false, true]) {
    const controller = new AbortController();
    if (aborted) controller.abort();
    new Function('controller', 'loadActiveWorkspace', code)(controller, async () => { calls++; });
    await settle();
  }
  assert.equal(calls, 1);
});
test('accesibilidad estática: diálogo nativo, título, descripción, Escape y foco seguro', () => {
  const dialog = readFileSync(new URL('./DraftDialog.jsx', import.meta.url), 'utf8');
  for (const token of ['<dialog', 'showModal()', 'dialog.close()', 'aria-labelledby="draft-dialog-title"', 'aria-describedby="draft-dialog-description"', 'onCancel=', 'event.preventDefault()', 'cancelRef.current.focus()', 'composer.focus()', 'Seguir escribiendo', 'Descartar y continuar']) assert(dialog.includes(token), token);
  const history = readFileSync(new URL('./HistoryPanel.jsx', import.meta.url), 'utf8');
  assert(history.includes('htmlFor="history-order"')); assert(history.includes('id="history-order"'));
  assert(history.includes('sortConversationHistory(filterConversationHistory('));
  assert(history.includes("setOrder('newest')"));
});

test('efecto real del diálogo con DOM simulado: foco inicial en cancelar y retorno al compositor', () => {
  const source = readFileSync(new URL('./DraftDialog.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  useEffect(() => {') + '  useEffect(() => {'.length;
  const end = source.indexOf('  }, [open, composerRef]);', start);
  assert(start > 0 && end > start);
  const calls = [];
  const scope = {
    open: true,
    dialogRef: { current: { showModal: () => calls.push('modal'), close: () => calls.push('close') } },
    cancelRef: { current: { focus: () => calls.push('cancel-focus') } },
    composerRef: { current: { isConnected: true, disabled: false, focus: () => calls.push('composer-focus') } },
    document: { activeElement: { isConnected: true, focus: () => calls.push('previous-focus') } },
  };
  const runEffect = () => new Function(...Object.keys(scope), source.slice(start, end))(...Object.values(scope));
  const cleanup = runEffect();
  assert.deepEqual(calls, ['modal', 'cancel-focus']);
  cleanup(); assert.deepEqual(calls, ['modal', 'cancel-focus', 'close', 'composer-focus']);
  calls.length = 0;
  scope.composerRef.current = null;
  runEffect()(); assert.deepEqual(calls, ['modal', 'cancel-focus', 'close', 'previous-focus']);
  calls.length = 0; scope.open = false;
  assert.equal(runEffect(), undefined); assert.deepEqual(calls, []);
});


test('contexto legacy: una sola confirmación integra aviso y borrador; cancelar no abre', () => {
  const f = fixture({ history: [{ ...record, projectContext: undefined }] });
  f.requestConversation(22);
  assert.equal(f.scope.navigation.getSnapshot().phase, 'confirming');
  assert(f.state.contextNotice.includes('solo lectura'));
  f.scope.navigation.cancel();
  assert.equal(f.state.draft, '  borrador completo\n'); assert.deepEqual(f.calls, []);
});
test('consulta legacy aceptada sigue legible y no activa ningún workspace', async () => {
  const f = fixture();
  f.scope.api.privateGet = async path => ok(path.includes('/agents/') ? { id:'profesor', content:'instrucciones sintéticas' } : { ...payload, conversation:{...record,projectContext:undefined} });
  await f.open(22, () => true, true);
  assert.equal(f.state.conversationId,22); assert.equal(f.state.conversationProjectContext.canContinue,false);
  assert.equal(f.state.draft,''); assert.equal(f.state.section,'Chat');
});
test('cambio de contexto durante apertura conserva borrador y exige revisar el aviso', async () => {
  const f=fixture();
  f.scope.api.privateGet = async () => ok({ ...payload, conversation:{...record,projectContext:undefined} });
  await f.open(22,()=>true);
  assert.equal(f.state.conversationId,11);assert.equal(f.state.draft,'  borrador completo\n');
  assert(f.state.openError.includes('contexto'));assert.equal(f.state.history[0].projectContext.canContinue,false);
});
test('legacy/diferente/indisponible no envía ni solicita inferencia desde la UI',async()=>{
  for(const state of ['legacy','different','unknown','unavailable']) {
    const f=fixture({currentProject:{...project,state,canContinue:false}});
    await f.send();assert.deepEqual(f.calls,[]);assert.equal(f.state.draft,'  borrador completo\n');
  }
});
test('contexto desconocido al crear conserva texto y no añade mensajes',async()=>{
  const f=fixture({conversationId:null});let calls=0;
  f.scope.api.privatePost=async()=>{calls++;return ok({id:99,projectContext:{...project,state:'unknown',canContinue:false}});};
  await f.send();assert.equal(calls,1);assert.equal(f.state.conversationId,99);assert.equal(f.state.draft,'  borrador completo\n');
});
test('rechazo 409 de contexto conserva borrador aunque la UI tenía metadata antigua',async()=>{
  const f=fixture();f.scope.api.privatePost=async()=>({ok:false,status:409,json:async()=>({code:'PROJECT_CONTEXT'})});
  await f.send();assert.equal(f.state.draft,'  borrador completo\n');assert.equal(f.state.conversationProjectContext,null);
});
