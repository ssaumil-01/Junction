// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StationField } from '../src/components/StationField';
import { findStations } from '../src/lib/findStations';
import { I18nProvider } from '../src/lib/i18n';

const stop = (code: string, name: string) => ({ code, name, day: 1, arr: '10:00', dep: '10:05' });
const stops = [stop('SBC', 'Bengaluru'), stop('CNB', 'Kanpur Central'), stop('NZM', 'Hazrat Nizamuddin'), stop('NDLS', 'New Delhi')];
const codes = (q: string) => findStations(stops, q).stops.map((s) => s.code);

describe('findStations', () => {
  it('finds by code, by any part of the name, ignoring spaces and case', () => {
    expect(codes('')).toEqual(['SBC', 'CNB', 'NZM', 'NDLS']);
    expect(codes('ndls')).toEqual(['NDLS']);
    expect(codes('newdelhi ')).toEqual(['NDLS']);
    expect(codes('CENT')).toEqual(['CNB']);
  });
  it('forgives spelling slips, but lists nothing for a name that is not there', () => {
    expect(codes('nizamudin')).toEqual(['NZM']);
    expect(codes('kanpoor')).toEqual(['CNB']);
    expect(codes('Bangalore')).toEqual(['SBC']);
    expect(codes('Mumbai')).toEqual([]);
    expect(codes('xyz')).toEqual([]);
  });
});

describe('StationField', () => {
  afterEach(cleanup);
  const setup = () => {
    const onPick = vi.fn();
    const onSubmit = vi.fn((e) => e.preventDefault());
    render(<I18nProvider lang="en"><form onSubmit={onSubmit}><StationField id="b" label="f_board" stops={stops} value="SBC" onPick={onPick} /></form></I18nProvider>);
    const box = screen.getByRole('combobox', { name: 'Where do you get on?' }) as HTMLInputElement;
    return { onPick, onSubmit, box, type: (value: string) => { fireEvent.focus(box); fireEvent.change(box, { target: { value } }); } };
  };
  it('shows every stop on tap and picks the one tapped', () => {
    const { box, onPick } = setup();
    expect(box.value).toBe('Bengaluru (SBC)');
    fireEvent.focus(box);
    expect(screen.getAllByRole('option')).toHaveLength(4);
    fireEvent.click(screen.getByRole('option', { name: 'New Delhi (NDLS)' }));
    expect(onPick).toHaveBeenCalledWith('NDLS');
    expect(screen.queryByRole('listbox')).toBeNull();
  });
  it('Enter picks the marked station and does not send the form', () => {
    const { box, type, onPick, onSubmit } = setup();
    type('a');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith('CNB');
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it('moving on keeps a name that can only be one station, and otherwise the station already chosen', () => {
    const { box, type, onPick } = setup();
    type('kanpur');
    fireEvent.blur(box);
    expect(onPick).toHaveBeenCalledWith('CNB');
    onPick.mockClear();
    for (const q of ['a', 'nizamudin', 'Mumbai']) {
      type(q);
      if (q === 'Mumbai') expect(screen.getByText('No station by that name on this train.')).toBeTruthy();
      fireEvent.blur(box);
      expect(box.value).toBe('Bengaluru (SBC)');
    }
    expect(onPick).not.toHaveBeenCalled();
  });
});
