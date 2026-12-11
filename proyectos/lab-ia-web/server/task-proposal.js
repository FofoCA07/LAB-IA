import { randomUUID } from 'node:crypto';
import { generateDeterministicDiff } from './deterministic-diff.js';
import { taskReadError } from './task-file-reader.js';
import { validTaskReadResult } from '../shared/task-file-contract.js';
import { taskProposalLimits, validProposedContent } from '../shared/task-proposal-contract.js';

const failures = new WeakMap();
const messages = Object.freeze({
  PROPOSAL_SOURCE: 'Se requiere una lectura completa y autorizada de esta tarea.',
  PROPOSAL_STALE: 'Snapshot obsoleto o incompatible. No se preparó la propuesta.',
  PROPOSAL_DIFF: 'No se pudo generar un diff verificable dentro de sus límites.',
});
function failure(code) { const error = new Error(messages[code]); failures.set(error, code); return error; }
export function taskProposalError(error) {
  const code = failures.get(error) ?? (['READ_CHANGED','READ_UNAVAILABLE','READ_REJECTED'].includes(taskReadError(error).code) ? 'PROPOSAL_STALE' : 'PROPOSAL_DIFF');
  return { code, message: messages[code] };
}

// Intentionally NOT registered in createProposalStore: that store can claim/apply.
// This factory has no writer, model, shell or application capability.
export function createTaskProposalBuilder({ reader, diff = generateDeterministicDiff }) {
  return async function prepare({ taskId, stepId, project, sourceStep, source, proposedContent, version, createdAt, check }) {
    if (!reader?.verifySnapshot || !validTaskReadResult(source) || source.outcome !== 'complete'
      || !validProposedContent(proposedContent) || !validProposedContent(source.content)) throw failure('PROPOSAL_SOURCE');
    const deadline = Date.now() + taskProposalLimits.timeoutMs;
    const checkpoint = async () => { await check(); if (Date.now() >= deadline) throw new Error('Proposal timeout'); };
    await checkpoint();
    const snapshot = await reader.verifySnapshot(project, source, checkpoint);
    const generated = await diff({ path: source.path, originalContent: source.content, proposedContent, deadline });
    if (generated.path !== source.path || generated.changed !== (source.content !== proposedContent)
      || (!generated.changed && generated.patch !== '') || typeof generated.patch !== 'string' || Buffer.byteLength(generated.patch) > taskProposalLimits.diffBytes
      || (generated.changed && !generated.patch.startsWith(`diff --git a/${source.path} b/${source.path}\n--- a/${source.path}\n+++ b/${source.path}\n`))) throw failure('PROPOSAL_DIFF');
    // Revalidate after generation. External writers remain outside our locks.
    const after = await reader.verifySnapshot(project, source, checkpoint);
    if (snapshot.hash !== after.hash || snapshot.identity !== after.identity) throw new Error('Stale proposal');
    await checkpoint();
    const lines = generated.patch.split('\n').slice(3);
    return { kind: 'task_proposal', applicable: false, state: 'reviewable', validity: 'verified_at_creation',
      proposalId: randomUUID(), taskId, stepId, projectId: project.id, path: source.path, sourceStep, version, createdAt,
      originalHash: snapshot.hash, fileIdentity: snapshot.identity, originalContent: source.content, proposedContent,
      patch: generated.patch, added: lines.filter(line => line.startsWith('+')).length,
      removed: lines.filter(line => line.startsWith('-')).length };
  };
}
