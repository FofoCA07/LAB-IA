import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explicitTaskPlan, parseTaskList, taskActions } from './task-plan.js';
import { createTaskStore, validateTaskPlan, taskActionLabels } from '../server/task-store.js';

const project = { state: 'known', canContinue: true, id: 'a'.repeat(64), name: 'Proyecto sintético' };
const plan = () => explicitTaskPlan('Revisión supervisada', Object.keys(taskActions), 'Texto sintético');
async function fixture() {
  const store = createTaskStore({ getActiveProject: async () => project });
  await store.create(plan());
  return { store, data: { tasks: store.list(), volatile: true } };
}
test('plan explícito de la UI coincide con el contrato cerrado del servidor', () => {
  assert.deepEqual(Object.keys(taskActions), Object.keys(taskActionLabels));
  const input = plan();
  assert.deepEqual(validateTaskPlan(input), input);
  assert.throws(() => validateTaskPlan(explicitTaskPlan('x', ['shell'], 'x')));
});
test('lista real y progreso verificado se interpretan sin mutación', async () => {
  const { store, data } = await fixture();
  const before = structuredClone(data);
  assert.equal(parseTaskList(data).length, 1);
  assert.deepEqual(data, before);
  const task = data.tasks[0];
  const pending = await store.control(task.id, { command: 'request_step', version: task.version });
  await store.decide({ actionId: pending.approvalId, decision: 'approve_once' });
  assert.equal(parseTaskList({ tasks: store.list(), volatile: true })[0].completedSteps, 1);
});
for (const [name, change] of [
  ['estado', task => { task.state = 'inventado'; }],
  ['progreso', task => { task.completedSteps = 9; }],
  ['acción', task => { task.steps[0].action = 'shell'; }],
  ['identidad', task => { task.project.id = '../../private'; }],
  ['pasos', task => { task.steps = []; }],
  ['resultado', task => { task.steps[0].result = 'private'; }],
  ['aprobación', task => { task.approvalId = 'forged'; }],
]) test('respuesta manipulada rechazada: ' + name, async () => {
  const { data } = await fixture();
  change(data.tasks[0]);
  assert.throws(() => parseTaskList(data));
});
test('estado vacío es explícitamente volátil y datos de entrada no se publican', async () => {
  assert.deepEqual(parseTaskList({ tasks: [], volatile: true }), []);
  assert.throws(() => parseTaskList({ tasks: [] }));
  const { data } = await fixture();
  assert(!JSON.stringify(data).includes('Texto sintético'));
});
test('contratos estáticos: etiquetas, errores accesibles, sin persistencia ni ejecución externa', () => {
  const ui = readFileSync(new URL('./Tasks.jsx', import.meta.url), 'utf8');
  for (const id of ['task-objective', 'task-text']) {
    assert(ui.includes(`htmlFor="${id}"`));
    assert(ui.includes(`id="${id}"`));
  }
  assert(ui.includes('role="alert"'));
  assert(ui.includes('aria-live="polite"'));
  assert(ui.includes('/api/lab/api/actions/decision'));
  assert.doesNotMatch(ui, /localStorage|sessionStorage|indexedDB|document\.cookie|dangerouslySetInnerHTML|11434|child_process/);
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
  assert(app.includes("activeSection === 'Acciones' || activeSection === 'Tareas'"));
  assert(app.includes('<Tasks csrfToken={auth.csrfToken} onSessionExpired={invalidateSession} />'));
});
