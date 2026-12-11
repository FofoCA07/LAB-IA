export const DEFAULT_HISTORY_FILTERS = Object.freeze({ search: '', agentId: '', dateRange: 'all' });

// The backend writes actualizada_en with toISOString(). Require an explicit
// timezone and a real calendar date rather than guessing ambiguous dates.
export function parseHistoryTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]
    || hour > 23 || minute > 59 || second > 59) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function getHistoryAgentIds(history) {
  return [...new Set(history.map((conversation) => conversation?.agente_id)
    .filter((id) => typeof id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)))];
}

// referenceTime is supplied by the caller: no clock, requests or mutation here.
// Ranges include today and use local calendar boundaries, including DST days.
export function filterConversationHistory(history, filters = DEFAULT_HISTORY_FILTERS, referenceTime) {
  const search = typeof filters.search === 'string' ? filters.search.trim().toLowerCase() : '';
  const agentId = filters.agentId || '';
  const range = filters.dateRange || 'all';
  let start;
  let end;
  if (range !== 'all') {
    const ranges = { today: 1, '7days': 7, '30days': 30 };
    if (!Object.hasOwn(ranges, range) || !Number.isFinite(referenceTime)) return [];
    const days = ranges[range];
    start = new Date(referenceTime);
    if (!Number.isFinite(start.getTime())) return [];
    start.setHours(0, 0, 0, 0);
    end = new Date(start);
    end.setDate(end.getDate() + 1);
    start.setDate(start.getDate() - days + 1);
  }
  return history.filter((conversation) => {
    if (!conversation || typeof conversation !== 'object') return false;
    if (search && (typeof conversation.titulo !== 'string'
      || !conversation.titulo.toLowerCase().includes(search))) return false;
    if (agentId && conversation.agente_id !== agentId) return false;
    if (range !== 'all') {
      const updated = parseHistoryTimestamp(conversation.actualizada_en);
      if (updated === null || updated < start.getTime() || updated >= end.getTime()) return false;
    }
    return true;
  });
}

// Unknown dates/titles always go last. Equal keys retain the incoming order.
export function sortConversationHistory(history, order = 'newest') {
  const mode = ['newest', 'oldest', 'title-asc', 'title-desc'].includes(order) ? order : 'newest';
  const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
  return history.map((conversation, index) => ({ conversation, index })).sort((left, right) => {
    const a = left.conversation;
    const b = right.conversation;
    let comparison;
    if (mode.startsWith('title-')) {
      const titleA = typeof a?.titulo === 'string' ? a.titulo.trim() : '';
      const titleB = typeof b?.titulo === 'string' ? b.titulo.trim() : '';
      if (!titleA !== !titleB) return titleA ? -1 : 1;
      comparison = collator.compare(titleA, titleB) * (mode === 'title-desc' ? -1 : 1);
    } else {
      const timeA = parseHistoryTimestamp(a?.actualizada_en);
      const timeB = parseHistoryTimestamp(b?.actualizada_en);
      if ((timeA === null) !== (timeB === null)) return timeA === null ? 1 : -1;
      comparison = (timeA === null ? 0 : timeA - timeB) * (mode === 'newest' ? -1 : 1);
    }
    return comparison || left.index - right.index;
  }).map(({ conversation }) => conversation);
}
