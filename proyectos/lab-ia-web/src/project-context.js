const idPattern = /^[a-f0-9]{64}$/;
const validName = value => typeof value === 'string' && value.length > 0 && value.length <= 80
  && !/[\\/]/.test(value)
  && !Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const validId = value => value === null || (typeof value === 'string' && idPattern.test(value));
export function normalizeProjectContext(value) {
  const fallback = { state: 'unknown', id: null, name: null, activeId: null, activeName: null, canContinue: false };
  if (!value || !['known', 'different', 'unknown', 'legacy', 'unavailable'].includes(value.state)
    || !validId(value.id) || !(value.name === null || validName(value.name))
    || !validId(value.activeId)
    || !(value.activeName === null || validName(value.activeName))
    || typeof value.canContinue !== 'boolean') return fallback;
  const context = { state: value.state, id: value.id, name: value.name, activeId: value.activeId, activeName: value.activeName, canContinue: value.canContinue };
  if (context.state === 'known' && (!context.id || !context.name || context.id !== context.activeId || !context.canContinue)) return fallback;
  if (['different', 'unavailable'].includes(context.state) && (!context.id || !context.name)) return fallback;
  if (context.state !== 'known' && context.canContinue) return fallback;
  return context;
}
export function reconcileProjectContext(origin, active) {
  const context = normalizeProjectContext(origin);
  const current = normalizeProjectContext(active);
  if (!['known', 'different'].includes(context.state)) return context;
  if (current.state !== 'known') return { ...context, state: 'unknown', canContinue: false };
  return { ...context, state: context.id === current.id ? 'known' : 'different',
    activeId: current.id, activeName: current.name, canContinue: context.id === current.id };
}
export function projectContextLabel(value) {
  const context = normalizeProjectContext(value);
  if (context.state === 'legacy') return 'Contexto antiguo o ambiguo · solo lectura';
  if (context.state === 'unknown') return 'Contexto no verificado · solo lectura';
  if (context.state === 'unavailable') return `Proyecto ${context.name || 'de origen'} no disponible · solo lectura`;
  if (context.state === 'different') return `Proyecto: ${context.name} · diferente del activo · solo lectura`;
  return `Proyecto: ${context.name}`;
}
