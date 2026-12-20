import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Stop } from '../lib/api';
import { findStations } from '../lib/findStations';
import { useI18n, type Key } from '../lib/i18n';
import { Icon } from './Icon';

type Props = { id: string; label: Key; stops: Stop[]; value: string; onPick: (code: string) => void; error?: string };

const nameOf = (s: Stop) => `${s.name} (${s.code})`;

/** Station box: tap to see every stop, or type a few letters. The box only ever shows a station that is really chosen. */
export function StationField({ id, label, stops, value, onPick, error }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const chosen = stops.find((s) => s.code === value);
  const found = findStations(stops, typed);

  const show = () => {
    if (open) return;
    setTyped('');
    setAt(Math.max(0, stops.findIndex((s) => s.code === value)));
    setOpen(true);
  };
  const pick = (s: Stop) => {
    onPick(s.code);
    setOpen(false);
  };
  useEffect(() => {
    const row = list.current?.children[at] as HTMLElement | undefined;
    if (open && row) list.current!.scrollTop = row.offsetTop - list.current!.clientHeight / 2 + row.offsetHeight / 2;
  }, [open, at, typed]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) show();
      else setAt((i) => Math.min(found.stops.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && open) {
      e.preventDefault(); // pick a station, do not send the form
      if (found.stops[at]) pick(found.stops[at]);
    } else if (e.key === 'Escape') setOpen(false);
  }

  return (
    <div className="field">
      <label htmlFor={id}>{t(label)}</label>
      <div className="box">
      <Icon name="pin" />
      <input
        id={id}
        ref={input}
        className="station"
        role="combobox"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && found.stops[at] ? `${id}-${found.stops[at].code}` : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-msg` : undefined}
        placeholder={t('stn_type')}
        value={open ? typed : chosen ? nameOf(chosen) : ''}
        onFocus={show}
        onClick={show}
        onChange={(e) => {
          setTyped(e.target.value);
          setAt(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          // Typed a name that can only be one station, then moved on without tapping it.
          if (open && found.exact && found.stops.length === 1) onPick(found.stops[0]!.code);
          setOpen(false);
        }}
      />
      </div>
      {open && found.stops.length > 0 && (
        <ul id={`${id}-list`} ref={list} className="station-list" role="listbox" aria-label={t(label)} onMouseDown={(e) => e.preventDefault()}>
          {found.stops.map((s, i) => (
            <li
              key={s.code}
              id={`${id}-${s.code}`}
              role="option"
              aria-selected={s.code === value}
              className={i === at ? 'at' : undefined}
              onClick={() => {
                pick(s);
                input.current?.blur(); // puts the phone's keyboard away
              }}
            >
              {nameOf(s)}
              {s.code === value && <Icon name="check" />}
            </li>
          ))}
        </ul>
      )}
      <p className="hint" role="status">{open && !found.stops.length ? t('stn_none') : ''}</p>
      {error && <p id={`${id}-msg`} className="error">{error}</p>}
    </div>
  );
}
