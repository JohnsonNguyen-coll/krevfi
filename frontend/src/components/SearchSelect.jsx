import { useEffect, useId, useRef, useState } from 'react';
import { appNavigationEvent } from '../appRoutes.js';
import { pageCount, Pagination } from './Pagination.jsx';

const pageSize = 8;
const normalize = text => text.toLowerCase().normalize('NFKD').replace(/\p{Diacritic}/gu, '');

export function SearchSelect({ label, placeholder, options, value, onChange, renderOption, disabled, className = '', paginated = true }) {
  const id = useId();
  const trigger = useRef(null);
  const panel = useRef(null);
  const search = useRef(null);
  const optionList = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [active, setActive] = useState(null);
  const selected = options.find(option => option.id === value);
  const term = normalize(query.trim());
  const matches = options.filter(option => normalize(option.id + ' ' + (option.name ?? '')).includes(term));
  const current = Math.min(page, pageCount(matches.length, pageSize) - 1);
  const start = paginated ? current * pageSize : 0;
  const end = paginated ? Math.min(start + pageSize, matches.length) : matches.length;
  const visible = paginated ? matches.slice(start, end) : matches;
  const list = id + '-options';

  function place() {
    if (!trigger.current || !panel.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const viewport = window.visualViewport;
    const height = viewport?.height ?? window.innerHeight;
    const top = viewport?.offsetTop ?? 0;
    const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 24);
    if (window.innerWidth <= 600 || height < 390) {
      Object.assign(panel.current.style, {
        left: '12px', width: 'calc(100% - 24px)', top: 'auto',
        bottom: Math.max(12, window.innerHeight - top - height + 12) + 'px',
        maxHeight: Math.max(100, height - 24) + 'px',
      });
      return;
    }
    const below = window.innerHeight - rect.bottom - 16;
    const above = rect.top - 16;
    const flip = below < 350 && above > below;
    panel.current.style.setProperty('--panel-reveal-offset', flip ? '6px' : '-6px');
    Object.assign(panel.current.style, {
      width: width + 'px',
      maxHeight: Math.max(120, Math.min(415, flip ? above : below)) + 'px',
      left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)) + 'px',
      top: flip ? 'auto' : rect.bottom + 6 + 'px',
      bottom: flip ? window.innerHeight - rect.top + 6 + 'px' : 'auto',
    });
  }

  useEffect(() => {
    if (!open) return;
    function onScroll(event) {
      if (event.target instanceof Node && panel.current?.contains(event.target)) return;
      place();
    }
    function onNavigate() {
      if (panel.current?.matches(':popover-open')) panel.current.hidePopover();
      setOpen(false);
    }
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    window.addEventListener('popstate', onNavigate);
    window.addEventListener(appNavigationEvent, onNavigate);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
      window.removeEventListener('popstate', onNavigate);
      window.removeEventListener(appNavigationEvent, onNavigate);
    };
  }, [open]);

  useEffect(() => {
    if (open && active !== null) document.getElementById(list + '-' + active)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, list]);

  function hide(restoreFocus = true) {
    if (panel.current?.matches(':popover-open')) panel.current.hidePopover();
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  function show() {
    if (disabled) return;
    setQuery('');
    const index = options.findIndex(option => option.id === value);
    if (paginated) setPage(Math.max(0, Math.floor(index / pageSize)));
    setActive(null);
    place();
    panel.current.showPopover();
    if (!paginated) optionList.current.scrollTop = 0;
    setOpen(true);
    search.current?.focus();
  }

  function choose(option) {
    if (!option || option.disabled) return;
    onChange(option.id);
    hide();
  }

  function handleKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      hide();
      return;
    }
    if (event.key === 'Enter' && active !== null) {
      event.preventDefault();
      choose(matches[active]);
      return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    let index = active ?? (step > 0 ? start - 1 : end);
    do { index += step; } while (matches[index]?.disabled);
    if (!matches[index]) return;
    setActive(index);
    if (paginated) setPage(Math.floor(index / pageSize));
  }

  function changePage(next) {
    setPage(next);
    setActive(null);
    search.current?.focus();
  }

  return <div className={'search-select ' + className}>
    <button type="button" ref={trigger} className="select-trigger" disabled={disabled}
      aria-label={label + ': ' + (selected?.name ?? selected?.id ?? placeholder)} aria-haspopup="listbox"
      aria-expanded={open} aria-controls={list} onClick={() => open ? hide() : show()}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          show();
        }
      }}>
      <span className="select-value">{selected ? renderOption(selected) : placeholder}</span>
      <span className="select-caret" aria-hidden="true" />
    </button>
    <div ref={panel} popover="auto" className="select-popover" onToggle={event => {
      if (event.newState === 'closed') setOpen(false);
    }} onKeyDown={event => { if (event.key === 'Escape' && event.target !== search.current) hide(); }}>
      <div className="select-search">
        <input ref={search} type="search" role="combobox" aria-label={'Search ' + label.toLowerCase()}
          aria-autocomplete="list" aria-expanded={open} aria-controls={list} placeholder={'Search ' + label.toLowerCase()}
          autoComplete="off" value={query} onKeyDown={handleKey}
          aria-activedescendant={active === null ? undefined : list + '-' + active}
          onChange={event => {
            setQuery(event.target.value);
            setPage(0);
            setActive(null);
            if (!paginated) optionList.current.scrollTop = 0;
          }} />
      </div>
      <div ref={optionList} className="select-options" role="listbox" aria-label={label} id={list}>
        {visible.map((option, index) => {
          const item = start + index;
          return <button type="button" role="option" tabIndex={-1} key={option.id} id={list + '-' + item}
            className={item === active ? 'select-option focused' : 'select-option'}
            disabled={option.disabled} aria-selected={option.id === value}
            onPointerDown={event => { if (event.pointerType === 'mouse') event.preventDefault(); }}
            onClick={() => choose(option)}>
            {renderOption(option)}{option.id === value && <small>Selected</small>}
          </button>;
        })}
      </div>
      {!matches.length && <p className="select-empty" role="status">No matches found.</p>}
      {paginated && <Pagination page={current} size={pageSize} total={matches.length} setPage={changePage} label={label} />}
    </div>
  </div>;
}
