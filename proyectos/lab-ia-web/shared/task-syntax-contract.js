import { validTaskFilePath } from './task-file-contract.js';

export const syntaxLimits = Object.freeze({ bytes: 8192, diagnostics: 1, messageLength: 160, timeoutMs: 2000,
  oldGenerationMb: 32, youngGenerationMb: 8, stackMb: 2, perTask: 2 });
export const syntaxLanguages = Object.freeze({ javascript: 'JavaScript', jsx: 'JavaScript con JSX',
  typescript: 'TypeScript (no soportado)', python: 'Python (no soportado)', java: 'Java (no soportado)', text: 'Texto (no soportado)' });
export const syntaxMessages = Object.freeze({
  SYNTAX_INVALID: 'Sintaxis no válida para el dialecto seleccionado (ECMAScript 2024).',
  UNSUPPORTED: 'No hay un analizador habilitado compatible con este lenguaje y archivo.',
  PARSER_ERROR: 'El analizador no pudo completar la operación.',
  PARSER_TIMEOUT: 'Se agotó el plazo del analizador; no se publicó un resultado de sintaxis.',
  PARSER_PROTOCOL: 'El analizador no produjo evidencia válida.',
});
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
export const validPosition = value => value === null || (Number.isSafeInteger(value) && value >= 1 && value <= 8193);
export const validParserVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(value) && value.length <= 32;
export function validSyntaxReport(value) {
  return value && ['VALID','INVALID','UNSUPPORTED','ERROR'].includes(value.status)
    && typeof value.language === 'string' && Object.hasOwn(syntaxLanguages, value.language)
    && value.capability === (value.status === 'UNSUPPORTED' ? 'UNSUPPORTED' : value.status === 'ERROR' ? 'ERROR' : 'SUPPORTED')
    && value.parser === (value.status === 'UNSUPPORTED' ? null : 'espree')
    && (validParserVersion(value.parserVersion) || (['UNSUPPORTED','ERROR'].includes(value.status) && value.parserVersion === null))
    && Array.isArray(value.diagnostics) && value.diagnostics.length === (value.status === 'VALID' ? 0 : 1)
    && value.diagnostics.every(d => d && typeof d.code === 'string' && Object.hasOwn(syntaxMessages,d.code) && d.message === syntaxMessages[d.code]
      && d.message.length <= syntaxLimits.messageLength && validPosition(d.line) && validPosition(d.column)
      && (value.status === 'INVALID' ? d.code === 'SYNTAX_INVALID' : value.status === 'UNSUPPORTED' ? d.code === 'UNSUPPORTED' : d.code.startsWith('PARSER_')));
}
export function validTaskSyntax(value) {
  return validSyntaxReport(value) && value.kind === 'syntax_analysis' && uuid(value.taskId) && uuid(value.stepId)
    && uuid(value.proposalId) && uuid(value.validationStepId) && hash(value.projectId) && validTaskFilePath(value.path)
    && hash(value.contentHash) && Number.isSafeInteger(value.version) && value.version > 0
    && Number.isSafeInteger(value.proposalVersion) && value.proposalVersion > 0
    && Number.isSafeInteger(value.validationStep) && value.validationStep > 0
    && Number.isSafeInteger(value.validationVersion) && value.validationVersion > 0
    && value.copyCleaned === true && value.originalUnchanged === true && value.functionalTests === false
    && value.validity === 'verified_at_analysis' && typeof value.analyzedAt === 'string' && Number.isFinite(Date.parse(value.analyzedAt));
}
