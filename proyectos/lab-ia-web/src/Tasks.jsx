import { syntaxLanguages } from '../shared/task-syntax-contract.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createLabApi } from './lab-api';
import './Tasks.css';
import {taskActions as names,taskStates as states,explicitTaskPlan,parseTaskList,taskApprovalDescription,canRetryTask} from './task-plan.js';

export default function Tasks({ csrfToken, onSessionExpired }) {
  const api = useMemo(() => createLabApi(csrfToken, onSessionExpired), [csrfToken, onSessionExpired]);
  const [tasks,setTasks] = useState([]),[objective,setObjective] = useState('');
  const [steps,setSteps] = useState(['verify_context','measure_text','review_plan']);
  const [proposalInputs,setProposalInputs] = useState({});
  const [parameters,setParameters] = useState([{}, {}, {}]);
  const [sample,setSample] = useState('Texto sintético para comprobar el paso.');
  const [error,setError] = useState(''),[loading,setLoading] = useState(true),[busy,setBusy] = useState(false),[approvingTask,setApprovingTask] = useState(null);
  const approving=approvingTask!==null;
  const pending = useRef(false),approvalPending = useRef(false),mounted = useRef(false);
  const requestVersion=useRef(0);
  const load = useCallback(async () => {
    const version=++requestVersion.current;
    const response = await api.privateGet('/api/lab/api/tasks');
    if (!response.ok) throw Error();
    const data = await response.json();
    const next=parseTaskList(data);
    if(mounted.current&&version===requestVersion.current)setTasks(next);
  },[api]);
  useEffect(() => {
    mounted.current=true;
    void load().catch(()=>{if(mounted.current)setError('No se pudieron consultar las tareas.');})
      .finally(()=>{if(mounted.current)setLoading(false);});
    return()=>{mounted.current=false;requestVersion.current+=1;};
  },[load]);
  async function mutate(path,body) {
    if(pending.current)return;
    pending.current=true;setBusy(true);setError('');
    try {
      const response=await api.privatePost(path,body);
      if(!response.ok)throw Error();
      await load();
    }catch{if(mounted.current){setError('Operación no completada. Actualiza y revisa el proyecto, el estado y la versión.');await load().catch(()=>{});}}
    finally{pending.current=false;if(mounted.current)setBusy(false);}
  }
  async function create(event) {
    event.preventDefault();
    await mutate('/api/lab/api/tasks',explicitTaskPlan(objective,steps,sample,parameters));
  }
  async function control(task,command,stepId) {
    // While an approval is checking metadata, pause/cancel first obtain its actual version.
    let version=task.version;
    if(approving&&['pause','cancel'].includes(command)) {
      try { const response=await api.privateGet(`/api/lab/api/tasks/${task.id}`);if(!response.ok)throw Error();version=(await response.json()).version; }
      catch{setError('No se pudo verificar el estado actual. No se envió el control.');return;}
    }
    await mutate(`/api/lab/api/tasks/${task.id}/control`,{command,version,...(stepId?{stepId}:{})});
  }
  async function approve(task) {
    if(approvalPending.current||pending.current||!task.approvalId)return;
    if(!window.confirm(taskApprovalDescription(task)))return;
    approvalPending.current=true;setApprovingTask(task.id);setError('');
    try {
      const response=await api.privatePost('/api/lab/api/actions/decision',{actionId:task.approvalId,decision:'approve_once'});
      await load();if(!response.ok)throw Error();
    }catch{if(mounted.current)setError('El paso no se completó. Revisa tarea, sesión y proyecto; no se reintentó automáticamente.');}
    finally{approvalPending.current=false;if(mounted.current)setApprovingTask(null);}
  }
  return <main className="tasks-panel" aria-labelledby="tasks-title">
    <h1 id="tasks-title">Tareas supervisadas</h1>
    <p>Planes explícitos, sin planificación IA. Verificaciones, lectura autorizada y propuestas revisables de texto del proyecto. No escribe en el proyecto. La validación y el análisis sintáctico usan copias temporales sin ejecutar código.</p>
    <p className="tasks-notice">Estado volátil: reiniciar el backend pierde tareas y aprobaciones. Los contenidos leídos también viven en memoria. No hay recuperación automática ni trabajos remotos.</p>
    <form onSubmit={event=>void create(event)} className="task-card">
      <label htmlFor="task-objective">Objetivo</label>
      <input id="task-objective" value={objective} onChange={e=>setObjective(e.target.value)} maxLength={500} required disabled={busy||approving}/>
      <label htmlFor="task-text">Texto suministrado para el cálculo (solo memoria; no se reproduce en resultados)</label>
      <textarea id="task-text" value={sample} onChange={e=>setSample(e.target.value)} maxLength={2000} disabled={busy||approving}/>
      <ol>{steps.map((action,index)=><li key={index}>
        <label htmlFor={`task-step-${index}`}>Paso {index+1}</label>
        <select id={`task-step-${index}`} value={action} disabled={busy||approving} onChange={e=>setSteps(old=>old.map((value,i)=>i===index?e.target.value:value))}>
          {Object.entries(names).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select>
        {action==='read_file'&&<>
          <label htmlFor={`task-path-${index}`}>Archivo relativo del paso {index+1}</label>
          <input id={`task-path-${index}`} value={parameters[index]?.path??'README.md'} maxLength={240}
            disabled={busy||approving} onChange={e=>setParameters(old=>old.map((value,i)=>i===index?{...value,path:e.target.value}:value))}
            aria-describedby={`task-path-help-${index}`} required />
          <p id={`task-path-help-${index}`} className="tasks-notice">Solo texto rastreado por Git. Sin ocultos, secretos ni symlinks. Archivo máximo 64 KiB; resultado máximo 8 KiB.</p>
        </>}
        {['inspect_read_result','prepare_proposal'].includes(action)&&<>
          <label htmlFor={`task-source-${index}`}>Número del paso de lectura anterior</label>
          {action==='prepare_proposal'?<select id={`task-source-${index}`} value={parameters[index]?.sourceStep??1} disabled={busy||approving}
            onChange={e=>setParameters(old=>old.map((value,i)=>i===index?{...value,sourceStep:Number(e.target.value)}:value))}>
            {steps.slice(0,index).map((value,i)=>value==='read_file'?<option key={i} value={i+1}>Paso {i+1}: {parameters[i]?.path??'README.md'}</option>:null)}
          </select>:<input id={`task-source-${index}`} type="number" min={1} max={Math.max(1,index)} value={parameters[index]?.sourceStep??1}
            disabled={busy||approving} onChange={e=>setParameters(old=>old.map((value,i)=>i===index?{...value,sourceStep:Number(e.target.value)}:value))} required />}
        </>}
        {action==='analyze_syntax'&&<>
          <label htmlFor={`task-validation-source-${index}`}>Validación previa para analizar</label>
          <select id={`task-validation-source-${index}`} value={parameters[index]?.validationStep??(steps.slice(0,index).indexOf('validate_proposal')+1)} disabled={busy||approving}
            onChange={e=>setParameters(old=>old.map((v,i)=>i===index?{...v,validationStep:Number(e.target.value)}:v))}>
            {steps.slice(0,index).map((v,i)=>v==='validate_proposal'?<option key={i} value={i+1}>Validación del paso {i+1}</option>:null)}
          </select>
          <label htmlFor={`task-language-${index}`}>Lenguaje del análisis</label>
          <select id={`task-language-${index}`} value={parameters[index]?.language??'javascript'} disabled={busy||approving}
            onChange={e=>setParameters(old=>old.map((v,i)=>i===index?{...v,language:e.target.value}:v))}>
            {Object.entries(syntaxLanguages).map(([id,label])=><option key={id} value={id}>{label}</option>)}
          </select><p className="tasks-notice">Solo sintaxis ECMAScript 2024/JSX. Sin ejecución, tipado ni resolución de dependencias.</p>
        </>}
        {action==='validate_proposal'&&<>
          <label htmlFor={`task-proposal-source-${index}`}>Propuesta anterior que se validará</label>
          <select id={`task-proposal-source-${index}`} value={parameters[index]?.proposalStep??(steps.slice(0,index).indexOf('prepare_proposal')+1)} disabled={busy||approving}
            onChange={e=>setParameters(old=>old.map((value,i)=>i===index?{...value,proposalStep:Number(e.target.value)}:value))}>
            {steps.slice(0,index).map((value,i)=>value==='prepare_proposal'?<option key={i} value={i+1}>Propuesta del paso {i+1}</option>:null)}
          </select><p className="tasks-notice">Un archivo en una copia mínima privada; sin ejecutar el código ni aplicar al original.</p>
        </>}
        {action==='prepare_proposal'&&<>
          <label htmlFor={`task-proposed-${index}`}>Contenido completo propuesto del paso {index+1}</label>
          <textarea id={`task-proposed-${index}`} value={parameters[index]?.proposedContent??''} maxLength={8192}
            disabled={busy||approving} onChange={e=>setParameters(old=>old.map((value,i)=>i===index?{...value,proposedContent:e.target.value}:value))}/>
          <p className="tasks-notice">Solo una lectura previa completa de esta tarea. Máximo 8 KiB UTF-8. Vacío propone eliminar el contenido, nunca el archivo. No aplica cambios.</p>
        </>}
        <button type="button" disabled={steps.length===1||busy||approving} onClick={()=>{setSteps(old=>old.filter((_,i)=>i!==index));setParameters(old=>old.filter((_,i)=>i!==index));}} aria-label={`Quitar paso ${index+1}`}>Quitar</button>
      </li>)}</ol>
      <div className="task-controls">
        <button type="button" disabled={steps.length>=8||busy||approving} onClick={()=>{setSteps(old=>[...old,'verify_context']);setParameters(old=>[...old,{}]);}}>Añadir paso</button>
        <button disabled={!objective.trim()||busy||approving}>Crear en proyecto activo verificado</button>
      </div>
    </form>
    <button type="button" onClick={()=>{setError('');void load().catch(()=>setError('No se pudieron actualizar las tareas.'));}}>Actualizar estado</button>
    {loading&&<p role="status">Cargando tareas…</p>}
    {error&&<p role="alert" className="chat-error">{error}</p>}
    {!loading&&tasks.length===0&&<p>No hay tareas en esta instancia del backend.</p>}
    <div aria-live="polite">{tasks.map(task=><article className="task-card" key={task.id}>
      <h2>{task.objective}</h2><p>Proyecto: {task.project.name} · {states[task.state]}</p>
      <p>Pasos comprobados: {task.completedSteps} de {task.steps.length}. Versión {task.version}.</p>
      {task.error&&<p role="alert">{task.error}</p>}
      <ol>{task.steps.map(step=><li key={step.id}>
        <strong>{step.label}</strong> · {step.state} · Intentos: {step.attempts}
        {step.action==='measure_text'&&<p>Entrada: {step.inputSummary.characters} caracteres; mínimo {step.inputSummary.minLength}.</p>}
        {step.action==='read_file'&&<p>Archivo: {step.inputSummary.path} · Permiso: leer una vez · Máximo devuelto: 8 KiB.</p>}
        {['inspect_read_result','prepare_proposal'].includes(step.action)&&<p>Fuente: paso {step.inputSummary.sourceStep}, dentro de esta tarea.</p>}
        {step.action==='prepare_proposal'&&step.state==='pending'&&task.state==='ready'
          &&task.steps[step.inputSummary.sourceStep-1].result?.outcome==='complete'&&<div>
          <label htmlFor={`proposal-input-${step.id}`}>Modificar propuesta tras leer el archivo</label>
          <textarea id={`proposal-input-${step.id}`} maxLength={8192} disabled={busy||approving}
            value={proposalInputs[step.id]??step.inputSummary.proposedContent}
            onChange={e=>setProposalInputs(old=>({...old,[step.id]:e.target.value}))}/>
          <button disabled={busy||approving||(proposalInputs[step.id]??step.inputSummary.proposedContent)===step.inputSummary.proposedContent}
            onClick={()=>void mutate(`/api/lab/api/tasks/${task.id}/control`,{command:'set_proposal',version:task.version,stepId:step.id,proposedContent:proposalInputs[step.id]??step.inputSummary.proposedContent})}>Guardar propuesta explícita sin ejecutar</button>
          <p className="tasks-notice">Guarda antes de solicitar aprobación. Cambiar la entrada actualiza la versión; no genera ni aplica el diff.</p>
        </div>}
        {step.action==='prepare_proposal'&&<details><summary>Contenido propuesto para autorización</summary><pre className="task-read-content" tabIndex={0}>{step.inputSummary.proposedContent||'(Contenido vacío)'}</pre></details>}
        {step.action==='analyze_syntax'&&<p>Fuente: validación del paso {step.inputSummary.validationStep} · {syntaxLanguages[step.inputSummary.language]}. {step.result?'':'NO VERIFICADO; requiere autorización independiente.'}</p>}
        {step.action==='analyze_syntax'&&approvingTask===task.id&&task.steps.find(item=>item.state==='pending')?.id===step.id&&<p role="status">Analizando sintaxis en copia temporal…</p>}
        {step.action==='validate_proposal'&&<p>Validación de la propuesta del paso {step.inputSummary.proposalStep}: {task.steps[step.inputSummary.proposalStep-1].result?.path??'Pendiente de preparar'}. {step.result?'':step.state==='failed'?'VALIDACIÓN FALLIDA.':'NO VERIFICADO; requiere autorización independiente.'}</p>}
        {step.action==='validate_proposal'&&approvingTask===task.id&&task.steps.find(item=>item.state==='pending')?.id===step.id&&<p role="status">Validando copia temporal…</p>}
        {step.result&&step.action==='analyze_syntax'?<section aria-label="Resultado de análisis sintáctico">
          <h3>Análisis sintáctico: {step.result.path}</h3>
          <p role="status">{({VALID:'Sintaxis válida',INVALID:'Sintaxis inválida',UNSUPPORTED:'Lenguaje no soportado',ERROR:'Error del analizador'})[step.result.status]} · {step.result.status}</p>
          <p>{syntaxLanguages[step.result.language]} · Analizador: {step.result.parser??'No disponible'} {step.result.parserVersion??''}</p>
          <p>Diagnósticos: {step.result.diagnostics.length}. SHA-256: <code title={step.result.contentHash}>{step.result.contentHash.slice(0,16)}…</code></p>
          <ul>{step.result.diagnostics.map((d,i)=><li key={i}>{d.line!==null?`Línea ${d.line}`:'Línea no disponible'}{d.column!==null?`, columna ${d.column}`:''}: {d.message}</li>)}</ul>
          <p>Propuesta <code>{step.result.proposalId}</code> · Validación del paso {step.result.validationStep} · {step.result.analyzedAt}</p>
          <p className="tasks-notice">Sintaxis válida no equivale a código funcional. No se ejecutó el contenido. Copia eliminada; original sin cambios en la verificación.</p>
        </section>:step.result&&step.action==='validate_proposal'?<section aria-label="Resultado de validación en copia">
          <h3>Validado en copia temporal: {step.result.path}</h3>
          <p role="status">Validación exitosa · Original sin cambios · Copia eliminada</p>
          <p className="tasks-notice">No significa probado funcionalmente. No se compiló ni ejecutó el código.</p>
          <p>Propuesta: <code>{step.result.proposalId}</code> · Versión {step.result.proposalVersion}</p>
          <p>Original SHA-256: <code title={step.result.originalHash}>{step.result.originalHash.slice(0,16)}…</code></p>
          <p>Resultado SHA-256: <code title={step.result.resultHash}>{step.result.resultHash.slice(0,16)}…</code></p>
          <p>{step.result.fileCount} archivo · {step.result.copyBytes} bytes · {step.result.validatedAt}</p>
          <p>Evidencia verificada en ese momento; no garantiza vigencia futura.</p>
        </section>:step.result&&step.action==='prepare_proposal'?<section aria-label="Propuesta revisable">
          <h3>Propuesta: {step.result.path}</h3>
          <p role="status">{step.result.state==='rejected'?'Rechazada':'Lista para revisión'} · NO APLICABLE</p>
          <p>Snapshot verificado al crear; no garantiza vigencia futura. +{step.result.added} / −{step.result.removed} líneas.</p>
          <p>Lectura del paso {step.result.sourceStep} · Hash original: <code>{step.result.originalHash}</code></p>
          <details><summary>Comparar original y propuesta</summary>
            <h4>Original leído</h4><pre className="task-read-content" tabIndex={0} aria-label="Original leído">{step.result.originalContent}</pre>
            <h4>Contenido propuesto</h4><pre className="task-read-content" tabIndex={0} aria-label="Contenido propuesto">{step.result.proposedContent}</pre>
          </details>
          <pre className="task-read-content" tabIndex={0} aria-label="Diff revisable">{step.result.patch||'Sin cambios: propuesta idéntica al original.'}</pre>
          {step.result.state==='reviewable'&&<button disabled={busy||approving} onClick={()=>void control(task,'reject_proposal',step.id)}>Rechazar propuesta</button>}
        </section>:step.result&&step.action==='read_file'?<>
          <p role="status">{step.result.outcome==='truncated'?'Resultado truncado':'Lectura completa'}: {step.result.returnedBytes} de {step.result.sourceBytes} bytes.</p>
          {step.result.outcome==='truncated'&&<p className="tasks-notice">Se muestra solo el prefijo autorizado. Los pasos posteriores no reciben el resto del archivo.</p>}
          <pre className="task-read-content" tabIndex={0} aria-label={`Contenido autorizado de ${step.result.path}`}>{step.result.content}</pre>
        </>:step.result&&<pre aria-label="Resultado verificado">{JSON.stringify(step.result,null,2)}</pre>}
        {step.error&&<p>{step.error}</p>}
      </li>)}</ol>
      <div className="task-controls">
        {task.state==='ready'&&<button disabled={busy||approving||task.steps.some(step=>step.action==='prepare_proposal'&&proposalInputs[step.id]!==undefined&&proposalInputs[step.id]!==step.inputSummary.proposedContent)} onClick={()=>void control(task,'request_step')}>{task.steps.find(step=>step.state==='pending')?.action==='validate_proposal'?'Validar en copia: solicitar autorización':task.steps.find(step=>step.state==='pending')?.action==='analyze_syntax'?'Analizar sintaxis: solicitar autorización':'Solicitar aprobación del siguiente paso'}</button>}
        {task.state==='awaiting_approval'&&<button disabled={busy||approving} onClick={()=>void approve(task)}>Permitir siguiente paso una vez</button>}
        {['ready','awaiting_approval','running'].includes(task.state)&&<button disabled={busy} onClick={()=>void control(task,'pause')}>Pausar</button>}
        {task.state==='paused'&&<button disabled={busy||approving} onClick={()=>void control(task,'resume')}>Reanudar sin ejecutar</button>}
        {task.state==='failed'&&<button disabled={busy||approving||!canRetryTask(task)} onClick={()=>void control(task,'retry')}>Preparar reintento con nueva aprobación</button>}
        {!['completed','failed','cancelled','cancelling'].includes(task.state)&&<button disabled={busy} onClick={()=>void control(task,'cancel')}>Cancelar antes de nuevas acciones</button>}
      </div>
      <details><summary>Historial de transiciones</summary><ol>{task.history.map(item=><li key={item.version}>{item.at}: {states[item.state]} ({item.stepId?`Paso ${task.steps.findIndex(step=>step.id===item.stepId)+1}: `:''}{item.event})</li>)}</ol></details>
    </article>)}</div>
  </main>;
}
