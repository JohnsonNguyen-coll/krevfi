import { useEffect, useRef } from 'react';

export function HeaderDropdown({ label, children, align = 'start', openOnHover = false }) {
  const dropdown = useRef(null);
  useEffect(() => {
    function dismiss(event) {
      const element = dropdown.current;
      if (element?.open && !element.contains(event.target)) element.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  function setMouseOpen(event, open) {
    if (openOnHover && event.pointerType === 'mouse') event.currentTarget.open = open;
  }

  return <details className={'header-dropdown align-' + align} ref={dropdown}
    onPointerEnter={event => setMouseOpen(event, true)} onPointerLeave={event => setMouseOpen(event, false)}
    onKeyDown={event => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return;
    event.preventDefault();
    event.currentTarget.open = false;
    event.currentTarget.querySelector('summary').focus();
  }}>
    <summary>{label}<span className="select-caret" aria-hidden="true" /></summary>
    <div className="header-dropdown-content">{children}</div>
  </details>;
}
