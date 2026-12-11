import { validTaskFilePath } from './task-file-contract.js';

export const taskProposalLimits = Object.freeze({ contentBytes: 8192, diffBytes: 32768, perTask: 2, timeoutMs: 3000 });
const bytes = value => new TextEncoder().encode(value).length;
export const validProposedContent = value => typeof value === 'string' && value.isWellFormed()
  && bytes(value) <= taskProposalLimits.contentBytes && !value.includes('\0');
export function validTaskProposal(value) {
  return value && value.kind === 'task_proposal' && value.applicable === false
    && ['reviewable', 'rejected'].includes(value.state) && value.validity === 'verified_at_creation'
    && /^[a-f0-9-]{36}$/.test(value.proposalId) && /^[a-f0-9-]{36}$/.test(value.taskId)
    && /^[a-f0-9-]{36}$/.test(value.stepId) && /^[a-f0-9]{64}$/.test(value.projectId)
    && /^[a-f0-9]{64}$/.test(value.originalHash) && /^[a-f0-9]{64}$/.test(value.fileIdentity)
    && validTaskFilePath(value.path) && Number.isSafeInteger(value.sourceStep) && value.sourceStep > 0
    && Number.isSafeInteger(value.version) && value.version > 0
    && Number.isFinite(Date.parse(value.createdAt))
    && validProposedContent(value.originalContent) && validProposedContent(value.proposedContent)
    && typeof value.patch === 'string' && bytes(value.patch) <= taskProposalLimits.diffBytes
    && Number.isSafeInteger(value.added) && value.added >= 0 && Number.isSafeInteger(value.removed) && value.removed >= 0;
}
