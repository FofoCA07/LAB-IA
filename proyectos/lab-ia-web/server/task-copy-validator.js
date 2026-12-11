import { constants } from 'node:fs';
import * as filesystem from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { generateDeterministicDiff } from './deterministic-diff.js';
import { taskReadError } from './task-file-reader.js';
import { validTaskProposal } from '../shared/task-proposal-contract.js';
import { taskValidationLimits } from '../shared/task-validation-contract.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = info => `${info.dev}:${info.ino}`;
const failures = new WeakMap();
const messages = Object.freeze({
  COPY_INVALID: 'Propuesta no disponible o incompatible con la validación.',
  COPY_STALE: 'Original obsoleto o proyecto incompatible. No se validó la copia.',
  COPY_FAILED: 'Validación fallida. No se pudo verificar la copia temporal.',
  COPY_BUSY: 'El límite de validaciones simultáneas está ocupado.',
  COPY_CLEANUP: 'No se confirmó la limpieza temporal. Se requiere revisión operativa.',
});
function failure(code) { const error = new Error(messages[code]); failures.set(error, code); return error; }
export function taskCopyError(error) {
  const code = failures.get(error) ?? (['READ_CHANGED','READ_REJECTED','READ_UNAVAILABLE'].includes(taskReadError(error).code) ? 'COPY_STALE' : 'COPY_FAILED');
  return { code, message: messages[code] };
}

// Dependency injection is backend-only, never request data. No project writer,
// application store, shell, evaluator or script runner is available here.
export function createTaskCopyValidator({ reader, diff = generateDeterministicDiff, io = filesystem }) {
  let active = 0; let cleanupUncertain = false;
  return async function validate({ taskId, stepId, project, proposalStep, proposal, source, version, check, inspect = null }) {
    if (!reader?.verifySnapshot || !validTaskProposal(proposal) || proposal.state !== 'reviewable'
      || proposal.taskId !== taskId || proposal.projectId !== project.id || proposal.originalContent !== source?.content
      || proposal.path !== source?.path || source?.outcome !== 'complete') throw failure('COPY_INVALID');
    if (cleanupUncertain) throw failure('COPY_CLEANUP');
    if (active >= taskValidationLimits.concurrent) throw failure('COPY_BUSY');
    active++;
    let directory, root, rootInfo, file, fileInfo, result, operationError, inspection;
    const deadline = Date.now() + taskValidationLimits.timeoutMs;
    const checkpoint = async () => { await check(); if (Date.now() >= deadline) throw failure('COPY_FAILED'); };
    const rootMatches = info => info.isDirectory() && identity(info) === identity(rootInfo)
      && (info.mode & 0o777n) === 0o700n && info.uid === BigInt(process.getuid());
    const anchored = () => `/proc/self/fd/${root.fd}/.`;
    const verifyRoot = async () => {
      if (!rootMatches(await root.stat({ bigint: true })) || !rootMatches(await io.lstat(directory, { bigint: true }))
        || await io.realpath(anchored()) !== directory) throw failure('COPY_FAILED');
    };
    const verifyOriginal = async () => {
      const snapshot = await reader.verifySnapshot(project, source, checkpoint);
      if (snapshot.hash !== proposal.originalHash || snapshot.identity !== proposal.fileIdentity) throw failure('COPY_STALE');
    };
    async function verifyFile(expected) {
      await checkpoint(); await verifyRoot();
      const info = await file.stat({ bigint: true });
      const named = await io.lstat(`${anchored()}/candidate`, { bigint: true });
      if (!info.isFile() || !named.isFile() || identity(info) !== identity(fileInfo) || identity(named) !== identity(fileInfo)
        || info.nlink !== 1n || (info.mode & 0o777n) !== 0o600n || info.size !== BigInt(expected.length)
        || named.nlink !== 1n || info.uid !== BigInt(process.getuid())) throw failure('COPY_FAILED');
      const bytes = Buffer.alloc(expected.length + 1); let offset = 0;
      while (offset < bytes.length) {
        await checkpoint(); const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break; offset += bytesRead;
      }
      if (offset !== expected.length || !bytes.subarray(0, offset).equals(expected)) throw failure('COPY_FAILED');
      if ((await io.readdir(anchored())).join() !== 'candidate') throw failure('COPY_FAILED');
      return bytes.subarray(0, offset);
    }
    async function write(bytes) {
      await checkpoint(); await verifyRoot();
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || info.nlink !== 1n || identity(info) !== identity(fileInfo)) throw failure('COPY_FAILED');
      await file.truncate(0);
      let offset = 0;
      while (offset < bytes.length) {
        await checkpoint(); const { bytesWritten } = await file.write(bytes, offset, Math.min(4096, bytes.length - offset), offset);
        if (bytesWritten <= 0) throw failure('COPY_FAILED'); offset += bytesWritten;
      }
    }
    async function cleanup() {
      let clean = true;
      try { await file?.close(); } catch { clean = false; }
      try {
        if (directory) {
          if (!rootInfo || !rootMatches(await io.lstat(directory, { bigint: true }))) throw failure('COPY_CLEANUP');
          if (root) {
            await verifyRoot();
            const entries = await io.readdir(anchored());
            if (entries.some(name => name !== 'candidate')) throw failure('COPY_CLEANUP');
            if (entries.includes('candidate')) await io.unlink(`${anchored()}/candidate`);
          }
          await io.rmdir(directory);
        }
      } catch { clean = false; }
      try { await root?.close(); } catch { clean = false; }
      return clean;
    }
    try {
      if (process.platform !== 'linux' || !constants.O_NOFOLLOW || !constants.O_DIRECTORY
        || await io.realpath('/tmp') !== '/tmp') throw failure('COPY_FAILED');
      await checkpoint(); await verifyOriginal();
      directory = await io.mkdtemp('/tmp/lab-task-copy-');
      rootInfo = await io.lstat(directory, { bigint: true });
      if (!rootMatches(rootInfo)) throw failure('COPY_FAILED');
      root = await io.open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      await verifyRoot();
      // Fixed private filename: the authorized project path is metadata only here.
      file = await io.open(`${anchored()}/candidate`, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      fileInfo = await file.stat({ bigint: true });
      const original = Buffer.from(proposal.originalContent), proposed = Buffer.from(proposal.proposedContent);
      if (original.length > taskValidationLimits.contentBytes || proposed.length > taskValidationLimits.contentBytes
        || digest(original) !== proposal.originalHash) throw failure('COPY_INVALID');
      await write(original); await verifyFile(original);
      await write(proposed); const verified = await verifyFile(proposed);
      const generated = await diff({ path: proposal.path, originalContent: proposal.originalContent,
        proposedContent: verified.toString('utf8'), deadline });
      if (generated.path !== proposal.path || generated.patch !== proposal.patch
        || generated.changed !== (proposal.originalContent !== proposal.proposedContent)) throw failure('COPY_FAILED');
      if (inspect !== null) {
        if (typeof inspect !== 'function') throw failure('COPY_INVALID');
        inspection = await inspect({ content: verified.toString('utf8'), path: proposal.path, deadline });
      }
      await verifyOriginal(); await verifyFile(proposed); await checkpoint();
      result = { kind: 'proposal_validation', outcome: 'validated', taskId, stepId, projectId: project.id,
        proposalId: proposal.proposalId, proposalVersion: proposal.version, proposalStep, version, path: proposal.path,
        originalHash: proposal.originalHash, resultHash: digest(verified), copyBytes: verified.length, fileCount: 1,
        originalUnchanged: true, diffVerified: true, cleanup: 'completed', functionalTests: false, validity: 'verified_at_validation' };
    } catch (error) { operationError = error; }
    finally {
      const clean = await cleanup();
      active--;
      if (!clean) { cleanupUncertain = true; operationError = failure('COPY_CLEANUP'); }
    }
    if (operationError) throw operationError;
    await verifyOriginal(); await checkpoint();
    return { ...result, ...(inspect ? { inspection } : {}), validatedAt: new Date().toISOString() };
  };
}
