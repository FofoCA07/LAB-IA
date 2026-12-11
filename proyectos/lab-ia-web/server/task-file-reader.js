import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { validProposalPath, openTrackedRegularFile, runProposalGit } from './change-proposal.js';
import { trackedModes } from './proposal-safety.js';
import { createWorkspaceLocks } from './proposal-store.js';
import { validTaskFilePath, taskReadLimits } from '../shared/task-file-contract.js';

const messages = Object.freeze({
  READ_REJECTED: 'Archivo rechazado por la política de lectura.',
  READ_UNAVAILABLE: 'Archivo o proyecto no disponible.',
  READ_CHANGED: 'El archivo cambió desde la aprobación; solicita una nueva.',
  READ_TOO_LARGE: 'Archivo rechazado: supera el máximo de 64 KiB.',
  READ_BINARY: 'Archivo rechazado: se requiere texto UTF-8 válido.',
  READ_SENSITIVE: 'Archivo rechazado: posible contenido sensible.',
  READ_TEMPORARY: 'No se verificó la lectura; revisa el estado antes de reintentar.',
  READ_UNSUPPORTED: 'Apertura segura no disponible en este entorno.',
});
const safeErrors = new WeakSet();
function failure(code) { const error = Object.assign(new Error(messages[code]), { code }); safeErrors.add(error); return error; }
export function taskReadError(error) {
  return safeErrors.has(error) ? { code: error.code, message: error.message } : { code: 'READ_TEMPORARY', message: messages.READ_TEMPORARY };
}
const stamp = info => [info.dev, info.ino, info.mode, info.nlink, info.size, info.mtimeNs, info.ctimeNs].map(String);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const projectId = (path, info) => createHash('sha256').update(JSON.stringify([path, Number(info.dev), Number(info.ino)])).digest('hex');

// No content reads in prepare(). A single-use approval stores only this private
// inode/size/time binding. Opening for I/O occurs only inside read(), after approval.
export function createTaskFileReader({ getProject, git = runProposalGit, locks = createWorkspaceLocks() }) {
  if (typeof getProject !== 'function') throw Error('Invalid task reader configuration');
  const prepared = new WeakSet();
  const evidence = new WeakMap();
  async function withFile(project, path, checkpoint, expected, consume) {
    let root, pin, file, release;
    const deadline = Date.now() + taskReadLimits.timeoutMs;
    const check = async () => { await checkpoint(); if (Date.now() >= deadline) throw failure('READ_TEMPORARY'); };
    try {
      if (process.platform !== 'linux' || !constants.O_NOFOLLOW || !constants.O_DIRECTORY) throw failure('READ_UNSUPPORTED');
      if (!validTaskFilePath(path) || !validProposalPath(path)) throw failure('READ_REJECTED');
      await check();
      const current = await getProject();
      if (!current || current.id !== project.id || typeof current.path !== 'string' || !isAbsolute(current.path)
        || await realpath(current.path) !== current.path) throw failure('READ_UNAVAILABLE');
      release = locks.acquire(current.path);
      if (!release) throw failure('READ_TEMPORARY');
      root = await open(current.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const rootInfo = await root.stat({ bigint: true });
      const anchor = `/proc/self/fd/${root.fd}/.`;
      if (!rootInfo.isDirectory() || projectId(current.path, rootInfo) !== project.id
        || await realpath(anchor) !== current.path) throw failure('READ_CHANGED');
      await check();
      let modes;
      try { modes = await trackedModes(current.path, [path], git, deadline); }
      catch { throw failure('READ_REJECTED'); }
      try { pin = await openTrackedRegularFile(anchor, path, modes[path], deadline, { pinOnly: true }); }
      catch (error) { throw failure(error.code === 'FILE_NOT_AVAILABLE' ? 'READ_UNAVAILABLE' : 'READ_REJECTED'); }
      const before = await pin.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 1n) throw failure('READ_REJECTED');
      if (before.size > BigInt(taskReadLimits.fileBytes)) throw failure('READ_TOO_LARGE');
      const binding = { projectId: project.id, path, mode: modes[path], stamp: stamp(before) };
      if (expected && !same(binding, expected)) throw failure('READ_CHANGED');
      await check();
      let result;
      if (consume) {
        // Follow only our still-open O_PATH descriptor, never an untrusted pathname.
        file = await open(`/proc/self/fd/${pin.fd}`, constants.O_RDONLY | constants.O_NONBLOCK);
        if (!same(stamp(await file.stat({ bigint: true })), stamp(before))) throw failure('READ_CHANGED');
        const chunks = []; let size = 0;
        while (true) {
          await check();
          const buffer = Buffer.alloc(Math.min(4096, taskReadLimits.fileBytes + 1 - size));
          const { bytesRead } = await file.read(buffer, 0, buffer.length, size);
          if (!bytesRead) break;
          size += bytesRead; if (size > taskReadLimits.fileBytes) throw failure('READ_TOO_LARGE');
          chunks.push(buffer.subarray(0, bytesRead));
        }
        const bytes = Buffer.concat(chunks, size);
        if (BigInt(size) !== before.size) throw failure('READ_CHANGED');
        let full;
        try { full = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
        catch { throw failure('READ_BINARY'); }
        if (Array.from(full).some(character => { const code = character.codePointAt(0); return code <= 8 || code === 11 || code === 12
          || (code >= 14 && code <= 31) || (code >= 127 && code <= 159) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069); })) throw failure('READ_BINARY');
        if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b/i.test(full)
          || /(?:password|passwd|api[_-]?key|secret|token)\s*[:=]\s*["'][^"'\r\n]{8,}["']/i.test(full)) throw failure('READ_SENSITIVE');
        const content = bytes.length <= taskReadLimits.resultBytes ? full
          : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, taskReadLimits.resultBytes), { stream: true });
        const returnedBytes = Buffer.byteLength(content);
        result = { path, outcome: returnedBytes < bytes.length ? 'truncated' : 'complete', content,
          sourceBytes: bytes.length, returnedBytes, limitBytes: taskReadLimits.resultBytes };
      }
      await check();
      // Detect replacements and in-place writes; do not publish stale content.
      if (!same(stamp(await pin.stat({ bigint: true })), stamp(before))) throw failure('READ_CHANGED');
      const again = await openTrackedRegularFile(anchor, path, modes[path], deadline, { pinOnly: true });
      try { if (!same(stamp(await again.stat({ bigint: true })), stamp(before))) throw failure('READ_CHANGED'); }
      finally { await again.close(); }
      const confirmed = await getProject();
      if (confirmed?.id !== project.id || confirmed.path !== current.path || await realpath(anchor) !== current.path
        || await realpath(current.path) !== current.path || projectId(current.path, await root.stat({ bigint: true })) !== project.id) throw failure('READ_CHANGED');
      if (!same(await trackedModes(current.path, [path], git, deadline), modes)) throw failure('READ_CHANGED');
      await check();
      if (consume) evidence.set(result, { binding, hash: createHash('sha256').update(result.content).digest('hex') });
      return consume ? result : binding;
    } catch (error) {
      if (safeErrors.has(error) || [401, 403, 409].includes(error.status)) throw error;
      throw failure('READ_TEMPORARY');
    } finally {
      await file?.close().catch(() => {}); await pin?.close().catch(() => {}); await root?.close().catch(() => {}); release?.();
    }
  }
  return Object.freeze({
    async prepare(project, path, checkpoint) { const binding = await withFile(project, path, checkpoint, null, false); prepared.add(binding); return binding; },
    async verifySnapshot(project, result, checkpoint) {
      const saved = evidence.get(result);
      if (!saved || result.outcome !== 'complete') throw failure('READ_REJECTED');
      const current = await withFile(project, saved.binding.path, checkpoint, saved.binding, true);
      const hash = createHash('sha256').update(current.content).digest('hex');
      if (current.outcome !== 'complete' || hash !== saved.hash || current.content !== result.content) throw failure('READ_CHANGED');
      return Object.freeze({ hash, identity: createHash('sha256').update(JSON.stringify(saved.binding)).digest('hex') });
    },
    read(project, path, binding, checkpoint) {
      if (!binding || !prepared.delete(binding)) return Promise.reject(failure('READ_REJECTED'));
      return withFile(project, path, checkpoint, binding, true);
    },
  });
}
