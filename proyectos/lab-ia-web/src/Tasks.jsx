import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createLabApi } from './lab-api';
import './Tasks.css';
import {taskActions as names,taskStates as states,explicitTaskPlan,parseTaskList} from './task-plan.js';

export default function Tasks({ csrfToken, onSessionExpired }) {
  const api = useMemo(() => createLabApi(csrfToken, onSessionExpired), [csrfToken, onSessionExpired]);
  const [tasks,setTasks] = useState([]),[objective,setObjective] = useState('');
  const [steps,setSteps] = useState(['verify_context','measure_text','review_plan']);
  const [sample,setSample] = useState('Texto sintético para comprobar el paso.');
  const [error,setError] = useState(''),[loading,setLoading] = useState(true),[busy,setBusy] = useState(false),[approving,setApproving] = useState(false);
  const pending = useRef(false),approvalPending = useRef(false),mounted = useRef(false);
  const load = useCallback(async () => {
    const response = await api.privateGet('/api/lab/api/tasks');
    if (!response.ok) throw Error();
    const data = await response.json();
    const next=parseTaskList(data);
    if(mounted.current)setTasks(next);
  },[api]);
  useEffect(() => {
    mounted.current=true;
    void load().catch(()=>{if(mounted.current)setError('No se pudieron consultar las tareas.');})
      .finally(()=>{if(mounted.current)setLoading(false);});
    return()=>{mounted.current=false;};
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
    await mutate('/api/lab/api/tasks',explicitTaskPlan(objective,steps,sample));
  }
  async function control(task,command) {
    // While an approval is checking metadata, pause/cancel first obtain its actual version.
    let version=task.version;
    if(approving&&['pause','cancel'].includes(command)) {
      try { const response=await api.privateGet(`/api/lab/api/tasks/${task.id}`);if(!response.ok)throw Error();version=(await response.json()).version; }
      catch{setError('No se pudo verificar el estado actual. No se envió el control.');return;}
    }
    await mutate(`/api/lab/api/tasks/${task.id}/control`,{command,version});
  }
  async function approve(task) {
    if(approvalPending.current||pending.current||!task.approvalId)return;
    if(!window.confirm('Permitir una sola vez el siguiente paso de esta tarea en el proyecto indicado. No ejecuta archivos ni comandos.'))return;
    approvalPending.current=true;setApproving(true);setError('');
    try {
      const response=await api.privatePost('/api/lab/api/actions/decision',{actionId:task.approvalId,decision:'approve_once'});
      await load();if(!response.ok)throw Error();
    }catch{if(mounted.current)setError('El paso no se completó. Revisa tarea, sesión y proyecto; no se reintentó automáticamente.');}
    finally{approvalPending.current=false;if(mounted.current)setApproving(false);}
  }
  return <main className="tasks-panel" aria-labelledby="tasks-title">
    <h1 id="tasks-title">Tareas supervisadas</h1>
    <p>Planes explícitos, sin planificación IA. Solo verificaciones de contexto y cálculos en memoria. No modifica archivos ni ejecuta comandos.</p>
    <p className="tasks-notice">Estado volátil: reiniciar el backend pierde tareas y aprobaciones. No hay recuperación automática ni trabajos remotos.</p>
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
        <button type="button" disabled={steps.length===1||busy||approving} onClick={()=>setSteps(old=>old.filter((_,i)=>i!==index))} aria-label={`Quitar paso ${index+1}`}>Quitar</button>
      </li>)}</ol>
      <div className="task-controls">
        <button type="button" disabled={steps.length>=8||busy||approving} onClick={()=>setSteps(old=>[...old,'verify_context'])}>Añadir paso</button>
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
        {step.result&&<pre aria-label="Resultado verificado">{JSON.stringify(step.result,null,2)}</pre>}
        {step.error&&<p>{step.error}</p>}
      </li>)}</ol>
      <div className="task-controls">
        {task.state==='ready'&&<button disabled={busy||approving} onClick={()=>void control(task,'request_step')}>Solicitar aprobación del siguiente paso</button>}
        {task.state==='awaiting_approval'&&<button disabled={busy||approving} onClick={()=>void approve(task)}>Permitir siguiente paso una vez</button>}
        {['ready','awaiting_approval','running'].includes(task.state)&&<button disabled={busy} onClick={()=>void control(task,'pause')}>Pausar</button>}
        {task.state==='paused'&&<button disabled={busy||approving} onClick={()=>void control(task,'resume')}>Reanudar sin ejecutar</button>}
        {task.state==='failed'&&<button disabled={busy||approving} onClick={()=>void control(task,'retry')}>Preparar reintento con nueva aprobación</button>}
        {!['completed','failed','cancelled','cancelling'].includes(task.state)&&<button disabled={busy} onClick={()=>void control(task,'cancel')}>Cancelar antes de nuevas acciones</button>}
      </div>
      <details><summary>Historial de transiciones</summary><ol>{task.history.map(item=><li key={item.version}>{item.at}: {states[item.state]} ({item.event})</li>)}</ol></details>
    </article>)}</div>
  </main>;
}
