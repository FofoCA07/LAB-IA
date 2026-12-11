// Trusted fixed worker. Content is data for a parser, never a module to load.
import { parentPort, workerData } from 'node:worker_threads';
import * as espree from 'espree';

let message;
try {
  espree.parse(workerData.content, { ecmaVersion: 2024, sourceType: workerData.commonjs ? 'script' : 'module',
    ecmaFeatures: { jsx: workerData.language === 'jsx', globalReturn: workerData.commonjs === true },
    loc: false, range: false, tokens: false, comment: false });
  message = { status: 'VALID', version: espree.version };
} catch (error) {
  message = error instanceof SyntaxError
    ? { status: 'INVALID', version: espree.version, line: error.lineNumber, column: error.column }
    : { status: 'ERROR', version: espree.version };
}
parentPort.postMessage(message);
parentPort.close();
