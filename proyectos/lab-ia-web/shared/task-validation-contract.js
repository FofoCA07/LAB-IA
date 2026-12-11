import { validTaskFilePath } from './task-file-contract.js';

export const taskValidationLimits = Object.freeze({ contentBytes: 8192, files: 1, concurrent: 2, perTask: 2, timeoutMs: 10000 });
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
export function validTaskValidation(value) {
  return value && value.kind === 'proposal_validation' && value.outcome === 'validated'
    && uuid(value.taskId) && uuid(value.stepId) && uuid(value.proposalId) && hash(value.projectId)
    && Number.isSafeInteger(value.version) && value.version > 0
    && Number.isSafeInteger(value.proposalVersion) && value.proposalVersion > 0
    && Number.isSafeInteger(value.proposalStep) && value.proposalStep > 0 && validTaskFilePath(value.path)
    && hash(value.originalHash) && hash(value.resultHash) && value.fileCount === 1
    && Number.isSafeInteger(value.copyBytes) && value.copyBytes >= 0 && value.copyBytes <= taskValidationLimits.contentBytes
    && value.originalUnchanged === true && value.diffVerified === true && value.cleanup === 'completed'
    && value.functionalTests === false && value.validity === 'verified_at_validation'
    && typeof value.validatedAt === 'string' && Number.isFinite(Date.parse(value.validatedAt));
}
