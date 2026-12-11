import { createHash } from 'node:crypto';
import { basename, posix } from 'node:path';

const hasControls = value => Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const validPath = value => typeof value === 'string' && value.length <= 4096
  && value.startsWith('/') && value !== '/workspace' && value !== '/'
  && posix.normalize(value) === value && !value.includes('\\') && !hasControls(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const empty = state => ({ state, id: null, name: null, activeId: null, activeName: null, canContinue: false });

// Additive table only. No historical row is rewritten or inferred from workspace.
export function createConversationProjects({ database, inspectActive, readRecentWorkspaces, realpath, stat }) {
  database.exec(`CREATE TABLE IF NOT EXISTS conversation_projects (
    conversation_id INTEGER PRIMARY KEY REFERENCES conversaciones(id) ON DELETE CASCADE,
    context_json TEXT NOT NULL
  )`);
  const columns = database.prepare('PRAGMA table_info(conversation_projects)').all();
  const keys = database.prepare('PRAGMA foreign_key_list(conversation_projects)').all();
  if (columns.length !== 2
    || columns[0].name !== 'conversation_id' || columns[0].type !== 'INTEGER' || columns[0].pk !== 1
    || columns[1].name !== 'context_json' || columns[1].type !== 'TEXT' || columns[1].notnull !== 1 || columns[1].pk !== 0
    || keys.length !== 1 || keys[0].table !== 'conversaciones' || keys[0].from !== 'conversation_id'
    || keys[0].to !== 'id' || keys[0].on_delete !== 'CASCADE') {
    throw new Error('El esquema de contexto de conversaciones es incompatible. Se requiere revisión; no se ha reparado automáticamente.');
  }
  async function identify(path) {
    if (!validPath(path) || await realpath(path) !== path) throw Error('Ambiguous project');
    const info = await stat(path);
    if (!info.isDirectory() || !Number.isSafeInteger(info.dev) || (!Number.isSafeInteger(info.ino) || info.ino <= 0)) throw Error('Invalid identity');
    if (await realpath(path) !== path) throw Error('Project changed');
    return { path, id: hash(JSON.stringify([path, info.dev, info.ino])),
      name: basename(path).slice(0, 80) || 'Proyecto local' };
  }
  async function active(status) {
    try {
      const current = status ?? await inspectActive();
      if (!current?.active || !current.running) return null;
      const project = await identify(current.workspace);
      // Revalidate the mount after asynchronous filesystem metadata checks.
      const confirmed = await inspectActive();
      if (!confirmed.active || !confirmed.running || confirmed.workspace !== project.path) return null;
      if ((await identify(project.path)).id !== project.id) return null;
      return project;
    } catch { return null; }
  }
  function read(id) {
    const row = database.prepare('SELECT context_json FROM conversation_projects WHERE conversation_id = ?').get(id);
    if (!row) return { legacy: true };
    try {
      const value = JSON.parse(row.context_json);
      if (value?.version === 1 && value.project === null) return { unknown: true };
      const project = value?.project;
      if (value?.version !== 1 || !validPath(project?.path) || !/^[a-f0-9]{64}$/.test(project?.id)
        || typeof project.name !== 'string' || !project.name || project.name.length > 80
        || (/[\\/]/.test(project.name) || hasControls(project.name))) return { unknown: true };
      return project;
    } catch { return { unknown: true }; }
  }
  async function describe(id, current, lookups = null) {
    const project = read(id);
    const base = { ...empty(project.legacy ? 'legacy' : 'unknown'), activeId: current?.id ?? null, activeName: current?.name ?? null };
    if (project.legacy || project.unknown) return base;
    Object.assign(base, { id: project.id, name: project.name });
    // Only backend-known recent paths or the active mount may be inspected.
    try {
      if (project.path !== current?.path) {
        const recent = lookups ? await lookups.recent() : (await readRecentWorkspaces()).split(/\r?\n/).filter(validPath);
        if (!recent.includes(project.path)) return { ...base, state: 'unavailable' };
      }
      const found = project.path === current?.path ? current : await (lookups ? lookups.identify(project.path) : identify(project.path));
      if (found.id !== project.id) return { ...base, state: 'unavailable' };
    } catch (error) {
      return { ...base, state: ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'unavailable' : 'unknown' };
    }
    if (!current) return base;
    const same = current.id === project.id;
    return { ...base, state: same ? 'known' : 'different', canContinue: same };
  }
  return {
    capture: () => active(),
    attach(id, project) {
      database.prepare('INSERT INTO conversation_projects (conversation_id, context_json) VALUES (?, ?)')
        .run(id, JSON.stringify({ version: 1, project }));
    },
    async activeContext(status) {
      const current = await active(status);
      return current ? { state: 'known', id: current.id, name: current.name, activeId: current.id, activeName: current.name, canContinue: true } : empty('unknown');
    },
    async list(conversations) {
      const current = await active();
      let recent;
      const identities = new Map();
      const lookups = {
        recent: () => recent ??= readRecentWorkspaces().then(text => text.split(/\r?\n/).filter(validPath)),
        identify(path) {
          if (!identities.has(path)) identities.set(path, identify(path));
          return identities.get(path);
        },
      };
      return Promise.all(conversations.map(async conversation => ({ ...conversation, workspace: '/workspace',
        projectContext: await describe(conversation.id, current, lookups) })));
    },
    async requireMatching(id) {
      const current = await active();
      const context = await describe(id, current);
      if (!context.canContinue) throw Object.assign(Error('Project context unavailable'), { code: 'PROJECT_CONTEXT' });
      return current.path;
    },
  };
}
