export const taskActions = Object.freeze({verify_context:'Verificar proyecto',measure_text:'Medir texto proporcionado',review_plan:'Resumir avance'});
export const taskStates = Object.freeze({ready:'Lista',awaiting_approval:'Esperando aprobación',running:'Ejecutando',paused:'Pausada',pausing:'Pausando al finalizar comprobación',cancelling:'Cancelando al finalizar comprobación',cancelled:'Cancelada',failed:'Fallida',completed:'Finalizada'});
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const text = (value,max) => typeof value==='string' && value.length>0 && value.length<=max;
export function explicitTaskPlan(objective, actions, sample) {
  return {objective,steps:actions.map(action=>({action,params:action==='measure_text'?{text:sample,minLength:1}:{}}))};
}
export function parseTaskList(data) {
  if (!data || data.volatile!==true || !Array.isArray(data.tasks) || data.tasks.length>64) throw Error('Invalid task list');
  for(const task of data.tasks) {
    if(!uuid(task?.id)||!text(task.objective,500)||!Object.hasOwn(taskStates,task.state)||!Number.isSafeInteger(task.version)||task.version<1
      ||!text(task.project?.name,80)||typeof task.project.id!=='string'||!/^[a-f0-9]{64}$/.test(task.project.id)
      ||!Array.isArray(task.steps)||task.steps.length<1||task.steps.length>8||!Array.isArray(task.history)||task.history.length>128
      ||!(task.error===null||text(task.error,200))||!(task.approvalId===null||uuid(task.approvalId)))throw Error('Invalid task');
    for(const step of task.steps) {
      if(!uuid(step?.id)||!Object.hasOwn(taskActions,step.action)||!text(step.label,100)
        ||!['pending','running','completed','failed','cancelled'].includes(step.state)||!Number.isSafeInteger(step.attempts)||step.attempts<0||step.attempts>3
        ||!(step.error===null||text(step.error,100))||!(step.result===null||(typeof step.result==='object'&&!Array.isArray(step.result)))
        ||(step.action==='measure_text'&&(!Number.isSafeInteger(step.inputSummary?.characters)||!Number.isSafeInteger(step.inputSummary?.minLength))))throw Error('Invalid step');
    }
    if(task.completedSteps!==task.steps.filter(step=>step.state==='completed').length)throw Error('Invalid progress');
    if(!task.history.every(item=>item&&Number.isSafeInteger(item.version)&&Object.hasOwn(taskStates,item.state)&&text(item.event,100)&&typeof item.at==='string'&&Number.isFinite(Date.parse(item.at))))throw Error('Invalid history');
  }
  return data.tasks;
}
