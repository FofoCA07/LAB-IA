import { useEffect, useRef } from 'react';

export default function DraftDialog({ open, onCancel, onConfirm, composerRef,
  title = '¿Descartar el mensaje sin enviar?',
  description = 'Tienes texto sin enviar. Si continúas, se descartará al cambiar de contexto.',
  cancelLabel = 'Seguir escribiendo', confirmLabel = 'Descartar y continuar' }) {
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    const composer = composerRef.current;
    dialog.showModal();
    cancelRef.current.focus();
    return () => {
      dialog.close();
      if (composer?.isConnected && !composer.disabled) composer.focus();
      else if (previous?.isConnected) previous.focus();
    };
  }, [open, composerRef]);

  return (
    <dialog ref={dialogRef} className="draft-dialog" aria-labelledby="draft-dialog-title"
      aria-describedby="draft-dialog-description"
      onCancel={event => { event.preventDefault(); onCancel(); }}
      onClose={() => { if (open) onCancel(); }}>
      <h2 id="draft-dialog-title">{title}</h2>
      <p id="draft-dialog-description">{description}</p>
      <div className="draft-dialog-actions">
        <button ref={cancelRef} type="button" className="agent-select" onClick={onCancel}>{cancelLabel}</button>
        <button type="button" className="agent-select draft-discard" onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}
