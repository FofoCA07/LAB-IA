export const taskReadLimits = Object.freeze({ fileBytes: 64 * 1024, resultBytes: 8 * 1024, timeoutMs: 10_000 });
const extensions = /\.(?:txt|md|js|jsx|mjs|cjs|ts|tsx|css|html|py|cs|java|go|rs|c|h|cpp)$/i;
const sensitive = /(?:secret|credential|credencial|password|passwd|token|private|backup|certificat|id_rsa|id_ed25519)/i;
const excluded = /^(?:node_modules|vendor|dist|build|coverage|logs?|config|auth|oauth|ssh|aws|azure|gcloud)(?:\.|$)/i;
// A deliberately narrow subset of the existing proposal path policy.
export function validTaskFilePath(path) {
  if (typeof path !== 'string' || path.length > 240 || !/^[A-Za-z0-9_/-]+(?:\.[A-Za-z0-9_.-]+)?$/.test(path)) return false;
  const parts = path.split('/');
  return parts.every(part => part.length > 0 && part.length <= 80 && !part.startsWith('.')
    && !sensitive.test(part) && !excluded.test(part)) && extensions.test(parts.at(-1));
}

export function validTaskReadResult(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 6 && ['path', 'outcome', 'content', 'sourceBytes', 'returnedBytes', 'limitBytes'].every(key => Object.hasOwn(value, key))
    && validTaskFilePath(value.path) && typeof value.content === 'string'
    && Number.isSafeInteger(value.sourceBytes) && value.sourceBytes >= 0 && value.sourceBytes <= taskReadLimits.fileBytes
    && Number.isSafeInteger(value.returnedBytes) && value.returnedBytes >= 0 && value.returnedBytes <= taskReadLimits.resultBytes
    && value.returnedBytes === new TextEncoder().encode(value.content).length && value.returnedBytes <= value.sourceBytes
    && value.limitBytes === taskReadLimits.resultBytes
    && value.outcome === (value.returnedBytes < value.sourceBytes ? 'truncated' : 'complete');
}
