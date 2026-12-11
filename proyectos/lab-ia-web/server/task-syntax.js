import { Worker } from 'node:worker_threads';
import { syntaxLimits, syntaxMessages, validPosition, validParserVersion, syntaxLanguages } from '../shared/task-syntax-contract.js';
import { validTaskFilePath } from '../shared/task-file-contract.js';

const workerUrl = new URL('./task-syntax-worker.js', import.meta.url);
function report(language, status, code, version = null, line = null, column = null) {
  return { language, status, capability: status === 'UNSUPPORTED' ? 'UNSUPPORTED' : status === 'ERROR' ? 'ERROR' : 'SUPPORTED',
    parser: status === 'UNSUPPORTED' ? null : 'espree', parserVersion: version,
    diagnostics: code ? [{ code, message: syntaxMessages[code], line: validPosition(line) ? line : null, column: validPosition(column) ? column : null }] : [] };
}
// Factory injection is for trusted backend tests only; URLs/options never come from requests.
export function createSyntaxAnalyzer({ makeWorker = options => new Worker(workerUrl, options) } = {}) {
  return async function analyze({ content, path, language, deadline, check }) {
    await check();
    if (typeof language !== 'string' || !Object.hasOwn(syntaxLanguages,language) || !validTaskFilePath(path) || typeof content !== 'string'
      || !content.isWellFormed() || content.includes('\0') || Buffer.byteLength(content) > syntaxLimits.bytes) throw new Error('Invalid syntax input');
    const extension = path.split('.').at(-1);
    if (!(language === 'javascript' && ['js','mjs','cjs'].includes(extension)) && !(language === 'jsx' && extension === 'jsx')) {
      return report(language,'UNSUPPORTED','UNSUPPORTED');
    }
    const budget = Math.min(syntaxLimits.timeoutMs, deadline - Date.now());
    if (!Number.isFinite(budget) || budget <= 0) return report(language,'ERROR','PARSER_TIMEOUT');
    return new Promise((resolve,reject) => {
      let worker, message, timer, interval, stopping = false, cancelError, reason, outputBytes = 0, checking = false;
      const stop = (code,error) => {
        if (stopping) return;
        stopping = true; reason = code; cancelError = error;
        // Settle only after exit: a deadline alone does not stop synchronous parsing.
        void worker.terminate().catch(() => {});
      };
      try {
        worker = makeWorker({ workerData: { content, language, commonjs: extension === 'cjs' }, execArgv: [], env: {},
          resourceLimits: { maxOldGenerationSizeMb: syntaxLimits.oldGenerationMb, maxYoungGenerationSizeMb: syntaxLimits.youngGenerationMb, stackSizeMb: syntaxLimits.stackMb },
          stdin: false, stdout: true, stderr: true });
        timer = setTimeout(() => stop('PARSER_TIMEOUT'), budget);
        interval = setInterval(async () => {
          if (checking || stopping) return;
          checking = true;
          try { await check(); } catch (error) { stop(null,error); }
          finally { checking = false; }
        },25);
        for (const stream of [worker.stdout,worker.stderr]) stream?.on('data',chunk => {
          outputBytes += chunk.length; if (outputBytes > 4096) stop('PARSER_PROTOCOL');
        });
        worker.on('message', value => {
          if (message || !value || typeof value !== 'object' || Array.isArray(value)
            || !['VALID','INVALID','ERROR'].includes(value.status) || !validParserVersion(value.version)
            || Object.keys(value).some(key=>!['status','version','line','column'].includes(key))) { stop('PARSER_PROTOCOL'); return; }
          message = value;
        });
        worker.on('error', () => { stop('PARSER_ERROR'); });
        worker.on('exit', code => {
          clearTimeout(timer); clearInterval(interval);
          if (cancelError) { reject(cancelError); return; }
          if (reason || code !== 0 || !message) { resolve(report(language,'ERROR',reason ?? 'PARSER_ERROR')); return; }
          const version = message.version;
          if (message.status === 'VALID') resolve(report(language,'VALID',null,version));
          else if (message.status === 'INVALID') resolve(report(language,'INVALID','SYNTAX_INVALID',version,message.line ?? null,message.column ?? null));
          else resolve(report(language,'ERROR','PARSER_ERROR',version));
        });
      } catch {
        clearTimeout(timer); clearInterval(interval);
        // Constructor failure means no worker was started.
        resolve(report(language,'ERROR','PARSER_ERROR'));
      }
    });
  };
}
