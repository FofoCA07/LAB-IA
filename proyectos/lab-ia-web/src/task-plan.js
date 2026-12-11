import { syntaxLanguages, validTaskSyntax } from '../shared/task-syntax-contract.js';
import { validTaskValidation } from '../shared/task-validation-contract.js';
import { validProposedContent, validTaskProposal } from '../shared/task-proposal-contract.js';
import { validTaskFilePath, validTaskReadResult, taskReadLimits } from '../shared/task-file-contract.js';
export const taskActions = Object.freeze({verify_context:'Verificar proyecto',measure_text:'Medir texto proporcionado',review_plan:'Resumir avance',read_file:'Leer archivo autorizado',inspect_read_result:'Consultar resultado de lectura',prepare_proposal:'Preparar propuesta no aplicable',validate_proposal:'Validar en copia temporal',analyze_syntax:'Analizar sintaxis'});
export const taskStates = Object.freeze({ready:'Lista',awaiting_approval:'Esperando aprobación',running:'Ejecutando',paused:'Pausada',pausing:'Pausando al finalizar comprobación',cancelling:'Cancelando al finalizar comprobación',cancelled:'Cancelada',failed:'Fallida',completed:'Finalizada'});
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const text = (value,max) => typeof value==='string' && value.length>0 && value.length<=max;
export function explicitTaskPlan(objective, actions, sample, parameters = []) {
  return {objective,steps:actions.map((action,index)=>({action,params:action==='measure_text'?{text:sample,minLength:1}
    :action==='read_file'?{path:parameters[index]?.path??'README.md'}
      :action==='analyze_syntax'?{validationStep:parameters[index]?.validationStep??(actions.slice(0,index).indexOf('validate_proposal')+1),language:parameters[index]?.language??'javascript'}
      :action==='validate_proposal'?{proposalStep:parameters[index]?.proposalStep??(actions.slice(0,index).indexOf('prepare_proposal')+1)}
      :action==='prepare_proposal'?{sourceStep:parameters[index]?.sourceStep??1,proposedContent:parameters[index]?.proposedContent??''}
      :action==='inspect_read_result'?{sourceStep:parameters[index]?.sourceStep??1}:{}}))};
}
export function taskApprovalDescription(task) {
  const index=task.steps.findIndex(step=>step.state==='pending'),step=task.steps[index];
  if(!step)throw Error('No hay paso pendiente');
  const target=step.action==='read_file'?` Archivo: ${step.inputSummary.path}; solo lectura, máximo ${taskReadLimits.resultBytes} bytes devueltos.`
    :step.action==='analyze_syntax'?` Validación del paso ${step.inputSummary.validationStep}: ${task.steps[step.inputSummary.validationStep-1].result?.path}. Lenguaje: ${step.inputSummary.language}. Worker aislado; solo parsing, sin ejecución ni aplicación al original.`
    :step.action==='validate_proposal'?` Propuesta del paso ${step.inputSummary.proposalStep}: ${task.steps[step.inputSummary.proposalStep-1].result?.path}. Solo copia temporal; no ejecuta código ni aplica al original.`
    :step.action==='prepare_proposal'?` Lectura del paso ${step.inputSummary.sourceStep}. Preparar diff NO autoriza aplicar. Revisa el contenido propuesto en el paso.`
    :step.action==='inspect_read_result'?` Resultado del paso ${step.inputSummary.sourceStep} de esta tarea.`:'';
  return `Permitir una vez: ${step.label}.${target} Proyecto: ${task.project.name}. Tarea ${task.id}, paso ${index+1}, versión ${task.version}. ${['validate_proposal','analyze_syntax'].includes(step.action)?'Escribe únicamente una copia temporal.':'No escribe.'} No ejecuta archivos ni comandos.`;
}
export function parseTaskList(data) {
  if (!data || data.volatile!==true || !Array.isArray(data.tasks) || data.tasks.length>64) throw Error('Invalid task list');
  for(const task of data.tasks) {
    if(!uuid(task?.id)||!text(task.objective,500)||!Object.hasOwn(taskStates,task.state)||!Number.isSafeInteger(task.version)||task.version<1
      ||!text(task.project?.name,80)||typeof task.project.id!=='string'||!/^[a-f0-9]{64}$/.test(task.project.id)
      ||!Array.isArray(task.steps)||task.steps.length<1||task.steps.length>8||!Array.isArray(task.history)||task.history.length>128
      ||!(task.error===null||text(task.error,200))||!(task.approvalId===null||uuid(task.approvalId)))throw Error('Invalid task');
    for(const [index,step] of task.steps.entries()) {
      if(!uuid(step?.id)||!Object.hasOwn(taskActions,step.action)||!text(step.label,100)
        ||!['pending','running','completed','failed','cancelled'].includes(step.state)||!Number.isSafeInteger(step.attempts)||step.attempts<0||step.attempts>3
        ||!(step.error===null||text(step.error,100))||!(step.result===null||(typeof step.result==='object'&&!Array.isArray(step.result)))
        ||(step.action==='measure_text'&&(!Number.isSafeInteger(step.inputSummary?.characters)||!Number.isSafeInteger(step.inputSummary?.minLength))))throw Error('Invalid step');
      if(step.action==='read_file' && (!validTaskFilePath(step.inputSummary?.path)||step.inputSummary.permission!=='read_once'
        ||step.inputSummary.maxFileBytes!==taskReadLimits.fileBytes||step.inputSummary.maxResultBytes!==taskReadLimits.resultBytes
        ||(step.result!==null&&(!validTaskReadResult(step.result)||step.result.path!==step.inputSummary.path||step.state!=='completed'))))throw Error('Invalid read step');
      if(['inspect_read_result','prepare_proposal'].includes(step.action) && (!Number.isSafeInteger(step.inputSummary?.sourceStep)||step.inputSummary.sourceStep<1
        ||step.inputSummary.sourceStep>index||task.steps[step.inputSummary.sourceStep-1]?.action!=='read_file'))throw Error('Invalid result reference');
      if(step.action==='prepare_proposal' && (!validProposedContent(step.inputSummary.proposedContent)
        || (step.result!==null && (!validTaskProposal(step.result) || step.result.taskId!==task.id || step.result.stepId!==step.id
          || step.result.projectId!==task.project.id || step.result.sourceStep!==step.inputSummary.sourceStep
          || step.result.path!==task.steps[step.inputSummary.sourceStep-1].inputSummary.path
          || step.result.originalContent!==task.steps[step.inputSummary.sourceStep-1].result?.content
          || step.result.proposedContent!==step.inputSummary.proposedContent || step.state!=='completed'))))throw Error('Invalid proposal');
      if(step.action==='validate_proposal') {
        const reference=step.inputSummary?.proposalStep;
        if(!Number.isSafeInteger(reference)||reference<1||reference>index||task.steps[reference-1]?.action!=='prepare_proposal')throw Error('Invalid validation reference');
        if(step.result!==null) {
          const p=task.steps[reference-1].result,v=step.result;
          if(!validTaskValidation(v)||step.state!=='completed'||!p||v.taskId!==task.id||v.stepId!==step.id||v.projectId!==task.project.id
            ||v.proposalId!==p.proposalId||v.proposalVersion!==p.version||v.proposalStep!==reference||v.path!==p.path||v.originalHash!==p.originalHash)throw Error('Invalid validation');
        }
      }
      if(step.action==='analyze_syntax') {
        const reference=step.inputSummary?.validationStep;
        if(!Number.isSafeInteger(reference)||reference<1||reference>index||task.steps[reference-1]?.action!=='validate_proposal'
          ||typeof step.inputSummary?.language!=='string'||!Object.hasOwn(syntaxLanguages,step.inputSummary.language))throw Error('Invalid syntax reference');
        if(step.result!==null) {
          const v=task.steps[reference-1].result,a=step.result;
          if(!validTaskSyntax(a)||!v||a.taskId!==task.id||a.stepId!==step.id||a.projectId!==task.project.id||a.path!==v.path
            ||a.proposalId!==v.proposalId||a.proposalVersion!==v.proposalVersion||a.validationStep!==reference
            ||a.validationStepId!==task.steps[reference-1].id||a.validationVersion!==v.version||a.contentHash!==v.resultHash
            ||a.language!==step.inputSummary.language||step.state!==(a.status==='VALID'?'completed':'failed'))throw Error('Invalid syntax analysis');
        }
      }
    }
    if(task.completedSteps!==task.steps.filter(step=>step.state==='completed').length)throw Error('Invalid progress');
    if(!task.history.every(item=>item&&Number.isSafeInteger(item.version)&&Object.hasOwn(taskStates,item.state)&&text(item.event,100)&&(item.stepId===undefined||(uuid(item.stepId)&&task.steps.some(step=>step.id===item.stepId)))&&typeof item.at==='string'&&Number.isFinite(Date.parse(item.at))))throw Error('Invalid history');
  }
  return data.tasks;
}

export function canRetryTask(task) {
  return task.state==='failed' && task.steps.some(step=>step.state==='failed'&&step.attempts<3&&!['COPY_CLEANUP','SYNTAX_INVALID','SYNTAX_UNSUPPORTED'].includes(step.errorCode));
}
