import { useEffect, useId, useRef, useState } from 'react';
import { request } from '../lib/api';
import { type Destination, parseSuggestions } from '../lib/destinations';

type Props = { value: string; destinationLabel?: string; onChange: (value: string) => void; onSelect: (destination: Destination) => void };

export function SearchTypeahead({ value, destinationLabel, onChange, onSelect }: Props) {
  const inputId = useId();
  const listId = inputId + '-suggestions';
  const [enabled, setEnabled] = useState(false);
  const [composing, setComposing] = useState(false);
  const [result, setResult] = useState<{ term: string; items: Destination[] }>();
  const [cursor, setCursor] = useState(-1);
  const activeOption = useRef<HTMLLIElement>(null);
  const term = value.trim();
  const options = enabled && !composing && term.length >= 2 && result?.term === term ? result.items : [];
  const expanded = options.length > 0;
  const active = cursor >= 0 && cursor < options.length ? cursor : -1;
  const optionId = (index: number) => `${listId}-${index}`;

  useEffect(() => {
    if (!enabled || composing || term.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { data } = await request<unknown>('/api/destinations?' + new URLSearchParams({ q: term }), { signal: controller.signal });
        if (!controller.signal.aborted) {
          setResult({ term, items: parseSuggestions(data) });
          setCursor(-1);
        }
      } catch {
        // Autocomplete is optional. A failed search service never blocks SQL-backed room search.
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term, enabled, composing]);

  useEffect(() => { activeOption.current?.scrollIntoView?.({ block: 'nearest' }); }, [active]);

  function close() { setEnabled(false); setResult(undefined); setCursor(-1); }
  function select(index: number) {
    const destination = options[index];
    if (!destination) return;
    close();
    onSelect(destination);
  }

  return <div className="search-keywords">
    <label htmlFor={inputId}>Destination</label>
    <input id={inputId} type="search" maxLength={100} value={value} placeholder={destinationLabel||'City or property'}
      role="combobox" aria-autocomplete="list" aria-expanded={expanded}
      aria-controls={expanded ? listId : undefined} aria-activedescendant={active >= 0 ? optionId(active) : undefined}
      autoComplete="off" onBlur={close}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      onChange={event => {
        const next = event.target.value;
        setEnabled(true);
        if (next.trim() !== term) { setResult(undefined); setCursor(-1); }
        onChange(next);
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape' && enabled) {
          event.preventDefault(); close();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (!expanded) {
            if (term.length >= 2 && !enabled) { event.preventDefault(); setEnabled(true); }
            return;
          }
          event.preventDefault();
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          setCursor(active < 0 ? (delta === 1 ? 0 : options.length - 1) : (active + delta + options.length) % options.length);
        } else if (event.key === 'Enter' && active >= 0) {
          event.preventDefault(); select(active);
        } else if (event.key === 'Enter' && enabled) {
          close(); // Let Enter submit the ordinary free-text search.
        }
      }} />
    {expanded && <ul id={listId} className="suggestions" role="listbox" aria-label="Destination suggestions">
      {options.map((item, index) => <li key={`${item.kind}-${item.cityId}-${item.label}`} id={optionId(index)} role="option"
        aria-selected={index === active} ref={index === active ? activeOption : undefined}
        onPointerDown={event => event.preventDefault()} onClick={() => select(index)}>
        <span>{item.label}</span><small>{item.kind === 'city' ? 'City' : 'Listing'}</small>
      </li>)}
    </ul>}
  </div>;
}
