import test from 'node:test';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, realpath, stat, rm, rename, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createConversationProjects } from './conversation-projects.js';
import { createPrivateChatRoutes } from './chat-routes.js';
import { createPrivateWorkspaceRoutes } from './workspace-routes.js';
import { createSecurityStore } from './security-store.js';
import { createPublicMessageHandler } from './conversation-messages.js';
import { createChatReadPermission } from './chat-read-permission.js';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'lab-project-context-'));
  const a = join(directory, 'a', 'project'), b = join(directory, 'b', 'project');
  await mkdir(a, { recursive: true }); await mkdir(b, { recursive: true });
  const database = new DatabaseSync(':memory:');
  database.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE conversaciones (id INTEGER PRIMARY KEY, titulo TEXT, agente_id TEXT, modelo TEXT, workspace TEXT, creada_en TEXT, actualizada_en TEXT);
    CREATE TABLE mensajes (id INTEGER PRIMARY KEY, conversacion_id INTEGER REFERENCES conversaciones(id), rol TEXT, contenido TEXT, creado_en TEXT);
    INSERT INTO conversaciones VALUES(1,'Antigua','reviewer','qwen3:8b','/workspace','2026-12-10T00:00:00Z','2026-12-10T00:00:00Z');
    INSERT INTO conversaciones VALUES(2,'Antigua host','reviewer','qwen3:8b','/private/old-project','2026-12-10T00:00:00Z','2026-12-10T00:00:00Z');
    INSERT INTO mensajes VALUES(1,1,'user','Mensaje sintético antiguo','2026-12-10T00:00:00Z');`);
  t.after(async () => { database.close(); await rm(directory, { recursive: true, force: true }); });
  let active = a, recent = `${a}\n${b}\n`, beforeInspect = () => {};
  const counts = { inspect: 0, stat: 0, generate: 0, activate: 0 };
  const inspect = async () => { counts.inspect++;beforeInspect();return { active: Boolean(active), running: true, workspace: active }; };
  const projects = createConversationProjects({ database, inspectActive: inspect, readRecentWorkspaces: async () => recent,
    realpath, stat: async path => { counts.stat++;return stat(path); } });
  const store = createSecurityStore(); const session = store.pair(store.createPairing());
  const csrf = store.getSession(session.sessionId).csrfToken;
  const json = (response, status, body) => Object.assign(response, { status, body });
  const chat = { isGenerating: () => false, respond: async (_req,res) => { counts.generate++;json(res,200,{ state:'completed' }); },getTurn:()=>assert.fail('not used') };
  const routes = createPrivateChatRoutes({ projects, store, database, chat, json,
    addUserMessage:createPublicMessageHandler({ database, chat, json }),checkAgents:async()=>{},listAgents:async()=>[],loadAgent:async()=>'' });
  const workspaceRoutes = createPrivateWorkspaceRoutes({ projects, securityStore:store,json,
    inspectOpenCode:inspect,readRecentWorkspaces:async()=>recent,stat,
    acquireActivationLock:()=>()=>{},runLabOpen:async path=>{counts.activate++;active=path;} });
  async function request(path, { method='GET', body={}, headers={} }={}) {
    const req = Readable.from([JSON.stringify(body)]);
    Object.assign(req,{ method,url:path,headers:{ host:'localhost:5173',origin:'http://localhost:5173',cookie:`lab_session=${session.sessionId}`,
      'x-lab-csrf':csrf,'x-lab-request':'1','content-type':'application/json',...headers } });
    const response={ setHeader(){},once(){} };
    await (path.startsWith('/api/workspaces')?workspaceRoutes:routes)(req,response);
    return response;
  }
  const create = overrides => request('/api/conversations',{method:'POST',body:{titulo:'Nueva',agente_id:'reviewer',modelo:'qwen3:8b',workspace:'/forged/client/path',...overrides}});
  return { a,b,directory,database,projects,counts,request,create,store,session,
    setActive(value){active=value;},setRecent(value){recent=value;},beforeInspect(value){beforeInspect=value;} };
}

test('creación usa contexto del backend, identidad estable y persistencia separada', async t=>{
  const f=await fixture(t);const result=await f.create({projectContext:{id:'f'.repeat(64),state:'known'}});
  assert.equal(result.status,201);assert.equal(result.body.workspace,'/workspace');assert.equal(result.body.projectContext.state,'known');
  assert.equal(result.body.projectContext.name,'project');assert.equal(result.body.projectContext.canContinue,true);
  const stored=JSON.parse(f.database.prepare('SELECT context_json FROM conversation_projects WHERE conversation_id=?').get(result.body.id).context_json);
  assert.equal(stored.project.path,f.a);assert.equal(stored.project.id,result.body.projectContext.id);
  assert(!JSON.stringify(result.body).includes(f.directory));assert(!JSON.stringify(result.body).includes('/forged'));
  assert.equal((await f.projects.capture()).id,stored.project.id);assert.equal(f.counts.activate,0);
});
test('misma etiqueta con rutas diferentes no se confunde como el mismo proyecto',async t=>{
  const f=await fixture(t);const original=await f.create();f.setActive(f.b);
  const detail=await f.request(`/api/conversations/${original.body.id}`);
  assert.equal(detail.body.conversation.projectContext.state,'different');
  assert.notEqual(detail.body.conversation.projectContext.id,detail.body.conversation.projectContext.activeId);
  assert.equal(f.counts.activate,0);
  for(const suffix of ['messages','respond']) assert.equal((await f.request(`/api/conversations/${original.body.id}/${suffix}`,{method:'POST',body:{content:'sintético'}})).status,409);
  assert.equal(f.counts.generate,0);assert.equal(f.database.prepare('SELECT count(*) AS n FROM mensajes WHERE conversacion_id=?').get(original.body.id).n,0);
});
test('registros legacy /workspace y rutas de host siguen legibles sin inferir ni reescribir',async t=>{
  const f=await fixture(t);const before=f.database.prepare('SELECT * FROM conversaciones').all();
  for(const id of [1,2]) {
    const detail=await f.request(`/api/conversations/${id}`);assert.equal(detail.status,200);
    assert.equal(detail.body.conversation.projectContext.state,'legacy');assert.equal(detail.body.conversation.workspace,'/workspace');
    assert.equal((await f.request(`/api/conversations/${id}/respond`,{method:'POST'})).status,409);
  }
  assert.equal((await f.request('/api/conversations/1')).body.messages[0].contenido,'Mensaje sintético antiguo');
  assert.deepEqual(f.database.prepare('SELECT * FROM conversaciones').all(),before);
  assert.equal(f.database.prepare('SELECT count(*) AS n FROM conversation_projects').get().n,0);
});
test('contexto desconocido se registra explícitamente y no autoriza escritura',async t=>{
  const f=await fixture(t);f.setActive(null);const created=await f.create();
  assert.equal(created.status,201);assert.equal(created.body.projectContext.state,'unknown');
  assert.equal(JSON.parse(f.database.prepare('SELECT context_json FROM conversation_projects').get().context_json).project,null);
  assert.equal((await f.request(`/api/conversations/${created.body.id}/messages`,{method:'POST',body:{content:'x'}})).status,409);
});
test('un proyecto retirado del catálogo queda no disponible sin activar nada',async t=>{
  const f=await fixture(t);const created=await f.create();f.setActive(f.b);f.setRecent(`${f.b}\n`);
  const detail=await f.request(`/api/conversations/${created.body.id}`);
  assert.equal(detail.body.conversation.projectContext.state,'unavailable');assert.equal(f.counts.activate,0);
});
test('directorio eliminado o reemplazado no conserva una identidad anterior',async t=>{
  const f=await fixture(t);const created=await f.create();f.setActive(f.b);
  await rename(f.a,f.a+'-old');
  assert.equal((await f.request(`/api/conversations/${created.body.id}`)).body.conversation.projectContext.state,'unavailable');
  await mkdir(f.a);
  assert.equal((await f.request(`/api/conversations/${created.body.id}`)).body.conversation.projectContext.state,'unavailable');
});
test('rutas no canónicas y symlinks no producen asociaciones',async t=>{
  const f=await fixture(t);
  await symlink(f.a,join(f.directory,'alias'));
  for(const path of ['/workspace','/','/x/../y',join(f.directory,'alias')]) {
    f.setActive(path);assert.equal(await f.projects.capture(),null);
  }
});
test('contexto almacenado malformado o manipulado nunca habilita continuación',async t=>{
  const f=await fixture(t);const created=await f.create();
  for(const value of ['not JSON',JSON.stringify({version:1,project:{path:'/../../private',id:'f'.repeat(64),name:'fake'}}),JSON.stringify({version:999,project:null})]) {
    f.database.prepare('UPDATE conversation_projects SET context_json=? WHERE conversation_id=?').run(value,created.body.id);
    const detail=await f.request(`/api/conversations/${created.body.id}`);
    assert.equal(detail.body.conversation.projectContext.state,'unknown');assert.equal(detail.body.conversation.projectContext.canContinue,false);
  }
});
test('conversación y contexto se insertan atómicamente',async t=>{
  const f=await fixture(t);f.projects.attach=()=>{throw Error('fallo sintético');};
  assert.equal((await f.create()).status,500);
  assert.equal(f.database.prepare('SELECT count(*) AS n FROM conversaciones').get().n,2);
});
test('sin sesión, CSRF inválido y expiración no inspeccionan ni escriben',async t=>{
  const f=await fixture(t);
  for(const [headers,status] of [[{cookie:undefined},401],[{'x-lab-csrf':'forged'},403]]) {
    assert.equal((await f.request('/api/conversations',{method:'POST',body:{},headers})).status,status);
    assert.equal(f.counts.inspect,0);
  }
  f.store.revokeSession(f.session.sessionId);
  assert.equal((await f.create()).status,401);assert.equal(f.counts.inspect,0);
});
test('revocación durante captura se revalida antes de persistir',async t=>{
  const f=await fixture(t);f.beforeInspect(()=>f.store.revokeSession(f.session.sessionId));
  assert.equal((await f.create()).status,401);
  assert.equal(f.database.prepare('SELECT count(*) AS n FROM conversaciones').get().n,2);
});
test('mismo workspace permite mensajes y respond; cambio se verifica en cada POST',async t=>{
  const f=await fixture(t);const created=await f.create();const id=created.body.id;
  assert.equal((await f.request(`/api/conversations/${id}/messages`,{method:'POST',body:{content:'Mensaje sintético'}})).status,201);
  assert.equal((await f.request(`/api/conversations/${id}/respond`,{method:'POST'})).status,200);
  f.setActive(f.b);
  assert.equal((await f.request(`/api/conversations/${id}/respond`,{method:'POST'})).status,409);assert.equal(f.counts.generate,1);
});
test('workspace active agrega contexto público; GET no activa proyectos',async t=>{
  const f=await fixture(t);const active=await f.request('/api/workspaces/active');
  assert.equal(active.status,200);assert.equal(active.body.projectContext.state,'known');
  assert.equal(f.counts.activate,0);
});
test('planificación de lectura no puede usar otro proyecto tras el control de respond',async()=>{
  let plans=0;
  const request=createChatReadPermission({ actionStore:{},locks:{},turns:{},
    getWorkspaceStatus:async()=>({available:true,running:true,workspace:'/synthetic/b'}),
    getConversationWorkspace:async id=>{assert.equal(id,1);return '/synthetic/a';},
    plan:async()=>{plans++;return {kind:'respond'};} });
  await assert.rejects(request({lastUserMessage:'sintético',turnId:'turn',turns:{get:()=>({conversationId:1}),transition(){}}}));
  assert.equal(plans,0);
});

test('cambio de montaje durante captura produce contexto desconocido',async t=>{
  const f=await fixture(t);f.beforeInspect(()=>{if(f.counts.inspect===2)f.setActive(f.b);});
  assert.equal(await f.projects.capture(),null);
});
test('el montaje activo verificado no depende de que exista historial reciente',async t=>{
  const f=await fixture(t);f.setRecent(null);
  const created=await f.create();assert.equal(created.status,201);assert.equal(created.body.projectContext.state,'known');
});


test('inicialización aditiva e idempotente preserva datos y contexto existentes', async t => {
  const f = await fixture(t);
  const created = await f.create();
  const rows = f.database.prepare('SELECT * FROM conversaciones').all();
  const contexts = f.database.prepare('SELECT * FROM conversation_projects').all();
  createConversationProjects({ database: f.database });
  assert.deepEqual(f.database.prepare('SELECT * FROM conversaciones').all(), rows);
  assert.deepEqual(f.database.prepare('SELECT * FROM conversation_projects').all(), contexts);
  assert.equal(created.status, 201);
});
test('esquema incompatible se rechaza sin reparar ni modificar historial', () => {
  const database = new DatabaseSync(':memory:');
  try {
    database.exec("CREATE TABLE conversaciones(id INTEGER PRIMARY KEY); INSERT INTO conversaciones VALUES(1); CREATE TABLE conversation_projects(wrong TEXT); INSERT INTO conversation_projects VALUES('evidencia')");
    assert.throws(() => createConversationProjects({ database }), /esquema.*incompatible/);
    assert.equal(database.prepare('SELECT wrong FROM conversation_projects').get().wrong, 'evidencia');
    assert.equal(database.prepare('SELECT count(*) AS n FROM conversaciones').get().n, 1);
  } finally { database.close(); }
});


test('SQLite en disco temporal: reapertura y tabla aditiva conservan esquema y filas legacy', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lab-project-schema-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'synthetic.sqlite');
  let database = new DatabaseSync(file);
  try {
    database.exec("PRAGMA foreign_keys=ON; CREATE TABLE conversaciones(id INTEGER PRIMARY KEY, workspace TEXT); INSERT INTO conversaciones VALUES(1,'/workspace')");
    const original = database.prepare("SELECT sql FROM sqlite_master WHERE name='conversaciones'").get().sql;
    createConversationProjects({ database }).attach(1, null);
    database.close(); database = new DatabaseSync(file);
    createConversationProjects({ database });
    assert.equal(database.prepare("SELECT sql FROM sqlite_master WHERE name='conversaciones'").get().sql, original);
    assert.equal(database.prepare('SELECT workspace FROM conversaciones WHERE id=1').get().workspace, '/workspace');
    assert.equal(database.prepare('SELECT count(*) AS n FROM conversation_projects').get().n, 1);
  } finally { database.close(); }
});
test('SQLite temporal de solo lectura falla sin crear tabla ni alterar datos', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lab-project-schema-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'synthetic.sqlite');
  const setup = new DatabaseSync(file);
  setup.exec('CREATE TABLE conversaciones(id INTEGER PRIMARY KEY); INSERT INTO conversaciones VALUES(1)'); setup.close();
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    assert.throws(() => createConversationProjects({ database }));
    assert.equal(database.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='conversation_projects'").get().n, 0);
    assert.equal(database.prepare('SELECT count(*) AS n FROM conversaciones').get().n, 1);
  } finally { database.close(); }
});
for (const stage of ['schema', 'insert']) test(`interrupción de proceso sintético durante ${stage}: recuperación transaccional`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lab-project-schema-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'synthetic.sqlite');
  const setup = new DatabaseSync(file);
  setup.exec("PRAGMA foreign_keys=ON; CREATE TABLE conversaciones(id INTEGER PRIMARY KEY, workspace TEXT); INSERT INTO conversaciones VALUES(1,'/workspace')"); setup.close();
  const code = `import { DatabaseSync } from 'node:sqlite';
    import { createConversationProjects } from ${JSON.stringify(new URL('./conversation-projects.js', import.meta.url).href)};
    const database = new DatabaseSync(${JSON.stringify(file)});
    database.exec('PRAGMA foreign_keys=ON');
    if (${JSON.stringify(stage)} === 'schema') database.exec('BEGIN');
    const projects = createConversationProjects({ database });
    if (${JSON.stringify(stage)} === 'insert') {
      database.exec("BEGIN; INSERT INTO conversaciones VALUES(2,'/workspace')"); projects.attach(2,null);
    }
    process.exit(17);`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding:'utf8', timeout:5000 });
  assert.equal(child.status, 17, child.stderr);
  const database = new DatabaseSync(file);
  try {
    assert.equal(database.prepare('SELECT count(*) AS n FROM conversaciones').get().n, 1);
    createConversationProjects({ database });
    assert.equal(database.prepare('SELECT count(*) AS n FROM conversation_projects').get().n, 0);
  } finally { database.close(); }
});


test('inicialización rechaza PK compuesta y FK ausente sin intentar reparar', () => {
  const schemas = [
    'CREATE TABLE conversation_projects(conversation_id INTEGER,context_json TEXT NOT NULL,PRIMARY KEY(conversation_id,context_json),FOREIGN KEY(conversation_id) REFERENCES conversaciones(id) ON DELETE CASCADE)',
    'CREATE TABLE conversation_projects(conversation_id INTEGER PRIMARY KEY,context_json TEXT NOT NULL)',
  ];
  for (const schema of schemas) {
    const database = new DatabaseSync(':memory:');
    try {
      database.exec('CREATE TABLE conversaciones(id INTEGER PRIMARY KEY)');database.exec(schema);
      assert.throws(() => createConversationProjects({ database }), /esquema.*incompatible/);
      assert.equal(database.prepare("SELECT sql FROM sqlite_master WHERE name='conversation_projects'").get().sql, schema);
    } finally { database.close(); }
  }
});
