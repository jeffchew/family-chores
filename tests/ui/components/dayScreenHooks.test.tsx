// Tests for the small hooks the kid's day screens share (src/web/useCalendarPendingMarks.ts and
// src/web/useClientIds.ts), rendered in happy-dom. The screens' own tests cover what a kid sees;
// these pin the two things a screen cannot show: the calendar observer is not rebuilt for a
// refresh that returns the same days, and a clientId stays put until it is forgotten.
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCalendarPendingMarks } from '../../../src/web/hooks/useCalendarPendingMarks';
import { useClientIds } from '../../../src/web/hooks/useClientIds';

describe('useCalendarPendingMarks', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Counts the observers the hook starts and stops, with a host div attached to the ref. */
  function watch(initial: string[] | undefined) {
    const real = globalThis.MutationObserver;
    let started = 0;
    let stopped = 0;
    class Counting extends real {
      constructor(cb: MutationCallback) {
        super(cb);
        started += 1;
      }
      override disconnect() {
        stopped += 1;
        super.disconnect();
      }
    }
    vi.stubGlobal('MutationObserver', Counting);
    const host = document.createElement('div');
    const view = renderHook(
      ({ dates }: { dates: string[] | undefined }) => {
        const ref = useCalendarPendingMarks(dates);
        // The hook reads the ref inside its effect, so the host must be there before it runs.
        if (ref.current === null) ref.current = host;
        return ref;
      },
      { initialProps: { dates: initial } },
    );
    return { view, host, counts: () => ({ started, stopped }) };
  }

  it('keeps one observer when a refresh returns the same days in a new array', () => {
    const { view, counts } = watch(['2026-12-01', '2026-12-02']);
    expect(counts()).toEqual({ started: 1, stopped: 0 });
    view.rerender({ dates: ['2026-12-01', '2026-12-02'] });
    view.rerender({ dates: ['2026-12-02', '2026-12-01'] });
    expect(counts()).toEqual({ started: 1, stopped: 0 });
  });

  it('starts a new observer when the days change, and stops the old one', () => {
    const { view, counts } = watch(['2026-12-01']);
    view.rerender({ dates: ['2026-12-01', '2026-12-05'] });
    expect(counts()).toEqual({ started: 2, stopped: 1 });
    view.rerender({ dates: undefined });
    expect(counts()).toEqual({ started: 3, stopped: 2 });
  });

  it('marks a day button by its label and clears the mark when the day is no longer pending', () => {
    const { view, host } = watch(['2026-12-01']);
    const day = document.createElement('button');
    day.className = 'cds--date-picker__day';
    day.setAttribute('aria-label', 'December 1, 2026');
    host.appendChild(day);
    view.rerender({ dates: ['2026-12-02'] });
    expect(day.classList.contains('has-pending')).toBe(false);
    expect(day.hasAttribute('data-pending')).toBe(false);
    view.rerender({ dates: ['2026-12-01'] });
    expect(day.classList.contains('has-pending')).toBe(true);
    expect(day.getAttribute('data-pending')).toBe('true');
  });
});

describe('useClientIds', () => {
  it('gives the same id on every retry until it is forgotten, then a new one', () => {
    const { result } = renderHook(() => useClientIds());
    const first = result.current.get(7);
    expect(result.current.get(7)).toBe(first);
    expect(result.current.get(8)).not.toBe(first);
    result.current.forget(7);
    expect(result.current.get(7)).not.toBe(first);
  });

  it('keeps the same set across renders, and clear drops every id', () => {
    const { result, rerender } = renderHook(() => useClientIds());
    const ids = result.current;
    const one = ids.get(1);
    const two = ids.get(2);
    rerender();
    expect(result.current).toBe(ids);
    expect(result.current.get(1)).toBe(one);
    ids.clear();
    expect(ids.get(1)).not.toBe(one);
    expect(ids.get(2)).not.toBe(two);
  });
});
