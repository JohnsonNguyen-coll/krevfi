import { useEffect, useId, useRef } from 'react';

export function Modal({ className, title, subtitle, onClose, children }) {
  const dialog = useRef(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog className={'app-dialog ' + className} ref={dialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div>
      <header>
        <div>
          <h2 id={titleId}>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <button className="button secondary compact" type="button" autoFocus onClick={onClose}>Close</button>
      </header>
      {children}
    </div>
  </dialog>;
}
