import { createSyntaxAnalyzer } from './task-syntax.js';
import { syntaxLanguages, syntaxLimits, validSyntaxReport } from '../shared/task-syntax-contract.js';
import { createTaskCopyValidator, taskCopyError } from './task-copy-validator.js';
import { taskValidationLimits, validTaskValidation } from '../shared/task-validation-contract.js';
import { randomUUID, createHash } from 'node:crypto';
import { createTaskProposalBuilder, taskProposalError } from './task-proposal.js';
import { validProposedContent, taskProposalLimits } from '../shared/task-proposal-contract.js';
import { validTaskFilePath, taskReadLimits, validTaskReadResult } from '../shared/task-file-contract.js';
import { taskReadError } from './task-file-reader.js';

const labels = { verify_context: 'Verificar contexto del proyecto', measure_text: 'Medir texto suministrado', review_plan: 'Resumir avance del plan', read_file: 'Leer archivo autorizado', inspect_read_result: 'Consultar resultado de lectura', prepare_proposal: 'Preparar propuesta no aplicable', validate_proposal: 'Validar en copia temporal', analyze_syntax: 'Analizar sintaxis' };
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
  && !Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const terminal = state => ['completed', 'failed', 'cancelled'].includes(state);
const reject = (status = 409) => Object.assign(new Error('Operación de tarea no disponible.'), { status });
export const taskActionLabels = Object.freeze(labels);

export function validateTaskPlan(input) {
  if (!exact(input, ['objective', 'steps']) || !text(input.objective, 500)
    || !Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 8) throw reject(400);
  const steps = input.steps.map((step, index) => {
    if (!exact(step, ['action', 'params']) || typeof step.action !== 'string' || !Object.hasOwn(labels, step.action)) throw reject(400);
    if (step.action === 'measure_text') {
      if (!exact(step.params, ['text', 'minLength']) || typeof step.params.text !== 'string' || step.params.text.length > 2000
        || step.params.text.includes('\0') || !Number.isSafeInteger(step.params.minLength)
        || step.params.minLength < 0 || step.params.minLength > 2000) throw reject(400);
    } else if (step.action === 'read_file') {
      if (!exact(step.params, ['path']) || !validTaskFilePath(step.params.path)) throw reject(400);
    } else if (step.action === 'analyze_syntax') {
      if (!exact(step.params, ['validationStep','language']) || !Number.isSafeInteger(step.params.validationStep)
        || step.params.validationStep < 1 || step.params.validationStep > index
        || typeof step.params.language !== 'string' || !Object.hasOwn(syntaxLanguages,step.params.language)
        || input.steps[step.params.validationStep - 1]?.action !== 'validate_proposal'
        || input.steps.slice(0,index).some(item=>item.action==='analyze_syntax'&&item.params?.validationStep===step.params.validationStep)) throw reject(400);
    } else if (step.action === 'validate_proposal') {
      if (!exact(step.params, ['proposalStep']) || !Number.isSafeInteger(step.params.proposalStep)
        || step.params.proposalStep < 1 || step.params.proposalStep > index
        || input.steps[step.params.proposalStep - 1]?.action !== 'prepare_proposal'
        || input.steps.slice(0, index).some(item => item.action === 'validate_proposal' && item.params?.proposalStep === step.params.proposalStep)) throw reject(400);
    } else if (['inspect_read_result', 'prepare_proposal'].includes(step.action)) {
      if (!exact(step.params, step.action === 'prepare_proposal' ? ['sourceStep', 'proposedContent'] : ['sourceStep'])
        || (step.action === 'prepare_proposal' && !validProposedContent(step.params.proposedContent)) || !Number.isSafeInteger(step.params.sourceStep)
        || step.params.sourceStep < 1 || step.params.sourceStep > index
        || input.steps[step.params.sourceStep - 1]?.action !== 'read_file') throw reject(400);
    } else if (!exact(step.params, [])) throw reject(400);
    return { action: step.action, params: structuredClone(step.params) };
  });
  if (steps.filter(step => step.action === 'prepare_proposal').length > taskProposalLimits.perTask) throw reject(400);
  if (steps.filter(step => step.action === 'validate_proposal').length > taskValidationLimits.perTask) throw reject(400);
  if (steps.filter(step=>step.action==='analyze_syntax').length > syntaxLimits.perTask) throw reject(400);
  return { objective: input.objective.trim(), steps };
}

// Volatile, bounded records. File I/O is delegated only to the closed, approved reader; no scheduler or commands.
export function createTaskStore({ getActiveProject, now = Date.now, maxTasks = 32, approvalTtl = 300_000, fileReader = null, proposalDiff, validationIo, validationDiff, syntaxWorkerFactory }) {
  if (typeof getActiveProject !== 'function' || !Number.isSafeInteger(maxTasks) || maxTasks < 1 || maxTasks > 64
    || !Number.isSafeInteger(approvalTtl) || approvalTtl < 1 || approvalTtl > 600_000) throw new Error('Configuración de tareas inválida.');
  const tasks = new Map(), approvals = new Map();
  const prepareProposal = createTaskProposalBuilder({ reader: fileReader, diff: proposalDiff });
  const validateCopy = createTaskCopyValidator({ reader: fileReader, io: validationIo, diff: validationDiff });
  const analyzeSyntax = createSyntaxAnalyzer({ makeWorker: syntaxWorkerFactory });
  const timestamp = () => new Date(now()).toISOString();
  function transition(task, state, event, step = null) {
    task.state = state; task.version++; task.updatedAt = timestamp();
    task.history.push({ version: task.version, state, event, at: task.updatedAt, ...(step ? { stepId: step.id } : {}) });
  }
  function invalidate(task) {
    for (const approval of approvals.values()) if (approval.taskId === task.id && approval.state === 'pending') approval.state = 'expired';
    task.approvalId = null;
  }
  function expire() {
    for (const approval of approvals.values()) if (approval.state === 'pending' && now() >= approval.until) {
      approval.state = 'expired';
      const task = tasks.get(approval.taskId);
      if (task?.approvalId === approval.actionId) { task.approvalId = null; transition(task, 'paused', 'approval_expired', task.steps.find(step => step.id === approval.stepId)); }
    }
  }
  function view(task) {
    return structuredClone({ id: task.id, objective: task.objective, project: task.project, state: task.state, version: task.version,
      createdAt: task.createdAt, updatedAt: task.updatedAt, history: task.history, error: task.error,
      approvalId: task.approvalId, completedSteps: task.steps.filter(step => step.state === 'completed').length,
      steps: task.steps.map(({ id, action, params, state, result, error, errorCode, attempts }) => ({ id, action, label: labels[action], state, result, error, errorCode, attempts,
        inputSummary: action === 'measure_text' ? { characters: params.text.length, minLength: params.minLength }
          : action === 'read_file' ? { path: params.path, permission: 'read_once', maxFileBytes: taskReadLimits.fileBytes, maxResultBytes: taskReadLimits.resultBytes }
            : action === 'analyze_syntax' ? { ...params } : action === 'validate_proposal' ? { proposalStep: params.proposalStep } : action === 'prepare_proposal' ? { sourceStep: params.sourceStep, proposedContent: params.proposedContent } : action === 'inspect_read_result' ? { sourceStep: params.sourceStep } : {} })) });
  }
  async function checkProject(project, authorize) {
    authorize();
    const current = await getActiveProject();
    authorize();
    if (!current || current.state !== 'known' || current.canContinue !== true || typeof current.id !== 'string' || !/^[a-f0-9]{64}$/.test(current.id)
      || !text(current.name, 80) || /[\\/]/.test(current.name) || (project && project.id !== current.id)) throw reject();
    return { id: current.id, name: current.name };
  }
  function find(id) { const task = tasks.get(id); if (!task) throw reject(404); return task; }
  return {
    async create(input, authorize = () => {}) {
      const plan = validateTaskPlan(input);
      const project = await checkProject(null, authorize);
      if (tasks.size >= maxTasks) throw reject(503);
      const task = { id: randomUUID(), objective: plan.objective, project, state: 'ready', version: 0,
        createdAt: timestamp(), updatedAt: timestamp(), history: [], error: null, approvalId: null, busy: false,
        steps: plan.steps.map(step => ({ ...step, id: randomUUID(), state: 'pending', attempts: 0, result: null, error: null, errorCode: null })) };
      transition(task, 'ready', 'created'); tasks.set(task.id, task); return view(task);
    },
    list() { expire(); return [...tasks.values()].map(view); },
    get(id) { expire(); return view(find(id)); },
    async control(id, body, authorize = () => {}) {
      expire(); const task = find(id);
      if (!exact(body, body?.command === 'set_proposal' ? ['command', 'version', 'stepId', 'proposedContent'] : body?.command === 'reject_proposal' ? ['command', 'version', 'stepId'] : ['command', 'version']) || !Number.isSafeInteger(body.version)
        || !['request_step', 'pause', 'resume', 'cancel', 'retry', 'reject_proposal', 'set_proposal'].includes(body.command)) throw reject(400);
      authorize(); if (body.version !== task.version) throw reject();
      const command = body.command;
      if (command === 'set_proposal') {
        const step = task.steps.find(item => item.id === body.stepId);
        const source = task.steps[(step?.params.sourceStep ?? 0) - 1];
        if (task.busy || task.history.length >= 120 || task.state !== 'ready' || step?.state !== 'pending'
          || step.action !== 'prepare_proposal' || source?.state !== 'completed'
          || !validTaskReadResult(source.result) || source.result.outcome !== 'complete' || !validProposedContent(body.proposedContent)) throw reject();
        task.busy = true;
        try {
          await checkProject(task.project, authorize);
          if (task.version !== body.version || task.state !== 'ready') throw reject();
          step.params.proposedContent = body.proposedContent;
          transition(task, 'ready', 'proposal_input_updated', step); return view(task);
        } finally { task.busy = false; }
      }
      if (command === 'reject_proposal') {
        const step = task.steps.find(item => item.id === body.stepId);
        if (task.busy || task.history.length >= 120 || step?.result?.kind !== 'task_proposal' || step.result.state !== 'reviewable') throw reject();
        const state = task.state === 'awaiting_approval' ? 'ready' : task.state;
        invalidate(task); step.result.state = 'rejected'; transition(task, state, 'proposal_rejected', step); return view(task);
      }
      if (command === 'cancel' && !terminal(task.state) && task.state !== 'cancelling') {
        invalidate(task); transition(task, task.state === 'running' || task.state === 'pausing' ? 'cancelling' : 'cancelled', 'cancel_requested'); return view(task);
      }
      if (task.history.length >= 120) throw reject();
      if (command === 'pause' && ['ready', 'awaiting_approval', 'running'].includes(task.state)) {
        invalidate(task); transition(task, task.state === 'running' ? 'pausing' : 'paused', 'pause_requested'); return view(task);
      }
      if (command === 'resume' && task.state === 'paused' && !task.busy) { task.error = null; transition(task, 'ready', 'resumed'); return view(task); }
      if (command === 'retry' && task.state === 'failed' && !task.busy) {
        const step = task.steps.find(step => step.state === 'failed');
        if (!step || step.attempts >= 3 || ['COPY_CLEANUP','SYNTAX_INVALID','SYNTAX_UNSUPPORTED'].includes(step.errorCode)) throw reject();
        step.state = 'pending'; step.result = null; step.error = null; step.errorCode = null; task.error = null;
        transition(task, 'ready', 'retry_requested'); return view(task);
      }
      if (command !== 'request_step' || task.state !== 'ready' || task.busy) throw reject();
      const version = task.version; task.busy = true;
      let preparingStep;
      try {
        await checkProject(task.project, authorize);
        if (task.version !== version || task.state !== 'ready') throw reject();
        const step = task.steps.find(step => step.state === 'pending'); if (!step) throw reject();
        preparingStep = step;
        let binding = null;
        if (step.action === 'read_file') {
          if (!fileReader) throw reject(503);
          binding = await fileReader.prepare(task.project, step.params.path, () => {
            authorize();
            if (task.version !== version || task.state !== 'ready') throw reject();
          });
          if (task.version !== version || task.state !== 'ready') throw reject();
        }
        if (step.action === 'validate_proposal') {
          const proposal = task.steps[step.params.proposalStep - 1].result;
          if (!proposal || proposal.kind !== 'task_proposal' || proposal.state !== 'reviewable') throw reject();
          binding = { proposalId: proposal.proposalId, proposalVersion: proposal.version,
            originalHash: proposal.originalHash, proposedHash: createHash('sha256').update(proposal.proposedContent).digest('hex') };
        }
        if (step.action === 'analyze_syntax') {
          const validationStep = task.steps[step.params.validationStep - 1], validation = validationStep.result;
          if (validationStep.state !== 'completed' || !validTaskValidation(validation)) throw reject();
          const proposal = task.steps[validation.proposalStep - 1].result;
          if (!proposal || proposal.state !== 'reviewable' || proposal.proposalId !== validation.proposalId
            || proposal.version !== validation.proposalVersion || createHash('sha256').update(proposal.proposedContent).digest('hex') !== validation.resultHash) throw reject();
          binding = { proposalId: proposal.proposalId, proposalVersion: proposal.version,
            validationId: validationStep.id, validationVersion: validation.version, contentHash: validation.resultHash, language: step.params.language };
        }
        // Bound receipts as well as tasks; approval IDs are never recycled.
        if (approvals.size >= 512) throw reject(503);
        transition(task, 'awaiting_approval', 'approval_requested', step);
        const actionId = randomUUID(); task.approvalId = actionId;
        approvals.set(actionId, { actionId, taskId: task.id, stepId: step.id, action: step.action, projectId: task.project.id,
          binding, paramsSignature: JSON.stringify(step.params), version: task.version, state: 'pending', until: now() + approvalTtl, createdAt: timestamp() });
        return view(task);
      } catch (error) {
        if (task.version === version && task.state === 'ready') {
          const info = taskReadError(error);
          if (preparingStep?.action === 'read_file' && !error.status) {
            preparingStep.state = 'failed'; preparingStep.attempts++;
            preparingStep.error = info.message; preparingStep.errorCode = info.code; task.error = info.message;
            transition(task, 'failed', 'read_preparation_failed', preparingStep);
          } else {
            task.error = 'No se verificó la admisión, sesión o proyecto. No se publicó una aprobación.';
            transition(task, 'paused', 'admission_failed');
          }
        }
        throw error.status ? error : reject(422);
      } finally { task.busy = false; }
    },
    ownsApproval(id) { return approvals.has(id); },
    listActions() {
      expire();
      return { actions: [...approvals.values()].map(approval => {
        const task = find(approval.taskId), step = task.steps.find(step => step.id === approval.stepId);
        return { actionId: approval.actionId, taskId: task.id, stepId: step.id, version: approval.version,
          action: step.action, agentId: 'folab-supervised', agentName: 'FOLAB supervisado', type: 'task_step',
          projectName: task.project.name, reason: `Tarea ${task.id}, paso ${task.steps.indexOf(step) + 1}: ${labels[step.action]}.${step.action === 'read_file' ? ` Archivo: ${step.params.path}. Solo lectura.` : ['inspect_read_result', 'prepare_proposal'].includes(step.action) ? ` Resultado del paso ${step.params.sourceStep}.` : ''} Versión ${approval.version}.`,
          resources: [labels[step.action], ...(step.action === 'analyze_syntax' ? [`Propuesta ${approval.binding.proposalId}, versión ${approval.binding.proposalVersion}; validación fuente ${approval.binding.validationId}, versión ${approval.binding.validationVersion}; archivo ${task.steps[step.params.validationStep - 1].result.path}; SHA-256 ${approval.binding.contentHash}; lenguaje ${approval.binding.language}; solo sintaxis, sin ejecución ni aplicación.`] : []), ...(step.action === 'validate_proposal' ? [`Propuesta: ${approval.binding.proposalId}; versión ${approval.binding.proposalVersion}; archivo ${task.steps[step.params.proposalStep - 1].result.path}; original SHA-256 ${approval.binding.originalHash}; resultado SHA-256 ${approval.binding.proposedHash}; solo una copia temporal, sin ejecución ni aplicación al original.`] : []), ...(step.action === 'prepare_proposal' ? [`Archivo: ${task.steps[step.params.sourceStep - 1].params.path}; propuesta SHA-256: ${createHash('sha256').update(step.params.proposedContent).digest('hex')}; solo preparar, NO APLICABLE.`] : []), ...(step.action === 'measure_text' ? [`Texto suministrado: ${step.params.text.length} caracteres; mínimo ${step.params.minLength}.`] : []), ...(step.action === 'read_file' ? [`Archivo: ${step.params.path}; READ una vez; máximo ${taskReadLimits.fileBytes} bytes de archivo, ${taskReadLimits.resultBytes} bytes devueltos.`] : []), ...( ['inspect_read_result', 'prepare_proposal'].includes(step.action) ? [`Resultado previo del paso ${step.params.sourceStep} de esta misma tarea. Preparar un diff no autoriza aplicar cambios.`] : [])],
          state: approval.state, createdAt: approval.createdAt, expiresAt: new Date(approval.until).toISOString() };
      }) };
    },
    async decide(body, { authorize = () => {} } = {}) {
      expire();
      if (!exact(body, ['actionId', 'decision']) || !['approve_once', 'deny'].includes(body.decision)) return { status: 400, body: { error: 'Solicitud no válida.' } };
      const approval = approvals.get(body.actionId);
      if (!approval || approval.state !== 'pending') return { status: 409, body: { error: 'Aprobación no disponible.' } };
      const task = find(approval.taskId), step = task.steps.find(step => step.id === approval.stepId);
      if (task.state !== 'awaiting_approval' || task.version !== approval.version || task.approvalId !== approval.actionId
        || approval.projectId !== task.project.id || approval.action !== step.action || approval.paramsSignature !== JSON.stringify(step.params) || step.state !== 'pending') return { status: 409, body: { error: 'Aprobación obsoleta.' } };
      authorize();
      if (body.decision === 'deny') {
        approval.state = 'denied'; task.approvalId = null; transition(task, 'paused', 'approval_denied', step); return { status: 200, body: { state: 'denied' } };
      }
      approval.state = 'running'; task.approvalId = null; step.state = 'running'; step.attempts++;
      task.busy = true; transition(task, 'running', 'step_started', step); const version = task.version;
      const guardStep = () => { authorize(); if (task.version !== version || now() >= approval.until) throw reject(); };
      const check = async () => { guardStep(); await checkProject(task.project, authorize); guardStep(); };
      try {
        await check();
        let result;
        if (step.action === 'verify_context') result = { verified: true, projectId: task.project.id };
        else if (step.action === 'measure_text') {
          if (step.params.text.length < step.params.minLength) throw reject();
          result = { characters: step.params.text.length, lines: step.params.text.split('\n').length, meetsMinimum: true };
        } else if (step.action === 'read_file') {
          if (!fileReader || !approval.binding) throw reject();
          result = await fileReader.read(task.project, step.params.path, approval.binding, guardStep);
          if (!validTaskReadResult(result) || result.path !== step.params.path) throw reject();
        } else if (step.action === 'prepare_proposal') {
          const source = task.steps[step.params.sourceStep - 1];
          if (source.state !== 'completed') throw reject();
          result = await prepareProposal({ taskId: task.id, stepId: step.id, project: task.project,
            sourceStep: step.params.sourceStep, source: source.result, proposedContent: step.params.proposedContent,
            version, createdAt: timestamp(), check });
        } else if (step.action === 'validate_proposal') {
          const proposal = task.steps[step.params.proposalStep - 1].result;
          if (!proposal || !approval.binding || proposal.proposalId !== approval.binding.proposalId
            || proposal.version !== approval.binding.proposalVersion || proposal.originalHash !== approval.binding.originalHash
            || createHash('sha256').update(proposal.proposedContent).digest('hex') !== approval.binding.proposedHash) throw reject();
          result = await validateCopy({ taskId: task.id, stepId: step.id, project: task.project,
            proposalStep: step.params.proposalStep, proposal, source: task.steps[proposal.sourceStep - 1].result, version, check });
        } else if (step.action === 'analyze_syntax') {
          const validationStep = task.steps[step.params.validationStep - 1], validation = validationStep.result;
          if (validationStep.state !== 'completed' || !validTaskValidation(validation) || !approval.binding
            || approval.binding.validationId !== validationStep.id || approval.binding.validationVersion !== validation.version
            || approval.binding.contentHash !== validation.resultHash || approval.binding.language !== step.params.language) throw reject();
          const proposal = task.steps[validation.proposalStep - 1].result;
          if (!proposal || proposal.proposalId !== approval.binding.proposalId || proposal.version !== approval.binding.proposalVersion
            || proposal.projectId !== task.project.id || proposal.originalHash !== validation.originalHash
            || createHash('sha256').update(proposal.proposedContent).digest('hex') !== validation.resultHash) throw reject();
          const copy = await validateCopy({ taskId: task.id, stepId: step.id, project: task.project,
            proposalStep: validation.proposalStep, proposal, source: task.steps[proposal.sourceStep - 1].result, version, check,
            inspect: ({content,path,deadline})=>analyzeSyntax({content,path,language:step.params.language,deadline,check:guardStep}) });
          if (!validSyntaxReport(copy.inspection) || copy.resultHash !== validation.resultHash) throw reject();
          result = { ...copy.inspection, kind:'syntax_analysis',taskId:task.id,stepId:step.id,projectId:task.project.id,
            proposalId:proposal.proposalId,proposalVersion:proposal.version,validationStep:step.params.validationStep,
            validationStepId:validationStep.id,validationVersion:validation.version,version,path:proposal.path,
            contentHash:copy.resultHash,copyCleaned:true,originalUnchanged:true,functionalTests:false,
            validity:'verified_at_analysis',analyzedAt:timestamp() };
        } else if (step.action === 'inspect_read_result') {
          const source = task.steps[step.params.sourceStep - 1];
          if (source.state !== 'completed' || !validTaskReadResult(source.result)) throw reject();
          result = { sourceStep: step.params.sourceStep, path: source.result.path, sourceOutcome: source.result.outcome,
            returnedBytes: source.result.returnedBytes, characters: source.result.content.length, lines: source.result.content.split('\n').length };
        } else result = { totalSteps: task.steps.length, previouslyCompleted: task.steps.filter(step => step.state === 'completed').length };
        await check();
        if (step.action === 'analyze_syntax' && result.status !== 'VALID') {
          step.result=result; step.state='failed'; step.error=result.diagnostics[0].message;
          step.errorCode=`SYNTAX_${result.status}`; task.error=step.error; approval.state=result.status==='ERROR'?'failed':'completed';
          transition(task,'failed',`syntax_${result.status.toLowerCase()}`,step);
          return { status:result.status==='ERROR'?422:200,body:{state:result.status==='ERROR'?'failed':'completed',taskId:task.id,stepId:step.id} };
        }
        step.result = result; step.state = 'completed'; approval.state = 'completed';
        transition(task, task.steps.every(step => step.state === 'completed') ? 'completed' : 'ready', 'step_completed', step);
        return { status: 200, body: { state: 'completed', taskId: task.id, stepId: step.id } };
      } catch (error) {
        approval.state = 'failed'; step.result = null;
        if (['validate_proposal','analyze_syntax'].includes(step.action) && taskCopyError(error).code === 'COPY_CLEANUP') {
          const info = taskCopyError(error); step.state = 'failed'; step.error = info.message; step.errorCode = info.code; task.error = info.message;
          transition(task, 'failed', 'copy_cleanup_failed', step);
        } else if (['pausing', 'cancelling'].includes(task.state)) {
          step.state = task.state === 'pausing' ? 'pending' : 'cancelled';
          transition(task, task.state === 'pausing' ? 'paused' : 'cancelled', 'step_stopped_safely', step);
        } else {
          step.state = 'failed';
          if (['read_file', 'prepare_proposal', 'validate_proposal','analyze_syntax'].includes(step.action)) {
            const info = step.action === 'read_file' ? taskReadError(error) : step.action === 'prepare_proposal' ? taskProposalError(error) : taskCopyError(error); step.error = info.message; step.errorCode = info.code; task.error = info.message;
          } else { step.error = 'STEP_NOT_VERIFIED'; task.error = 'No se pudo verificar el paso, la sesión o el contexto.'; }
          transition(task, 'failed', 'step_failed', step);
        }
        return { status: error.status === 401 || error.status === 403 ? error.status : 422, body: { state: 'failed', error: 'Paso no completado. Revisa tarea, sesión y proyecto.' } };
      } finally { task.busy = false; }
    },
  };
}

// Keep the existing authenticated approval boundary and the read store unchanged.
export function combineActionStores(reads, tasks) {
  return { listActions: () => ({ actions: [...reads.listActions().actions, ...tasks.listActions().actions] }),
    decide: (body, options) => tasks.ownsApproval(body?.actionId) ? tasks.decide(body, options) : reads.decide(body, options) };
}
