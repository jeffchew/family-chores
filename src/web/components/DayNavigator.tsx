// The "Today" button and date picker above a kid's day-based list (ADR 0012, ADR 0014, ADR 0022).
// Why it exists: My chores and the Shop both let a kid look back up to 30 days and act on a day up
// to 7 back, with the same picker, the same hidden phone keyboard and red marks on days that have
// something waiting for a parent. Each had its own copy.
// Run by: MyChores.tsx and Shop.tsx. The screen owns which day is shown (`day`) and what changing
// it resets; this only draws the controls and reports a picked day.

import { useCallback, useEffect, useRef } from 'react';
import { Button, preview__DatePicker as NextDatePicker } from '@carbon/react';
import { useCalendarPendingMarks } from '../hooks/useCalendarPendingMarks';
import { fromPickerDate, householdToday, toPickerDate } from '../lib/format';

// How far back the picker goes. Must match LOOKBACK_DAYS in the Worker (ADR 0012, ADR 0022).
export const LOOKBACK_DAYS = 30;

// How far back a missed chore or purchase can still be sent. Must match LATE_SEND_DAYS in the
// Worker (ADR 0014, ADR 0022).
export const LATE_SEND_DAYS = 7;

// The date is picked from the calendar, so the phone keyboard should stay hidden. allowInput={false}
// alone leaves the field focusable (it is not read only), and readOnly would also disable the
// calendar icon. inputMode "none" hides the keyboard and keeps both. Carbon forwards extra props to
// the <input> but does not list this one in its types, so it goes in through a spread.
const NO_KEYBOARD = { inputMode: 'none' };

export function DayNavigator({
  inputId,
  day,
  today,
  pendingDates,
  onPick,
  onToday,
}: {
  /** The id of the date input. */
  inputId: string;
  /** The day on screen, YYYY-MM-DD. */
  day: string;
  /** Today in the household's time zone, YYYY-MM-DD. The picker never goes past it. */
  today: string;
  /** Days that have something waiting for a parent, marked red in the calendar. */
  pendingDates?: string[];
  /** Called with a day (YYYY-MM-DD) the kid picked that differs from the one on screen. */
  onPick: (day: string) => void;
  /** Called when the kid taps Today. */
  onToday: () => void;
}) {
  const pickerRef = useCalendarPendingMarks(pendingDates);
  // The day on screen and the callback, readable from the picker callback without making it change
  // every render (the picker lists it as an effect dependency).
  const dayRef = useRef(day);
  const onPickRef = useRef(onPick);
  useEffect(() => {
    dayRef.current = day;
    onPickRef.current = onPick;
  }, [day, onPick]);

  // The picker reports a Date at local midnight of the chosen day.
  const pick = useCallback((dates: Date[]) => {
    const chosen = dates[0];
    if (!chosen) return;
    const next = fromPickerDate(chosen);
    // The picker also reports its starting value when it appears. Nothing to do then.
    if (next === dayRef.current) return;
    onPickRef.current(next);
  }, []);

  return (
    <div ref={pickerRef} className="day-nav">
      <Button kind="tertiary" size="md" disabled={day === today} onClick={onToday}>
        Today
      </Button>
      {/* Keyed by the day so the Today button can move the picker back to today. */}
      <NextDatePicker.DatePicker
        key={day}
        className="day-nav-picker"
        datePickerType="single"
        dateFormat="m/d/Y"
        allowInput={false}
        minDate={toPickerDate(householdToday(-LOOKBACK_DAYS))}
        maxDate={toPickerDate(today)}
        onChange={pick}
      >
        <NextDatePicker.DatePickerInput
          id={inputId}
          labelText="Date"
          hideLabel
          value={toPickerDate(day)}
          placeholder="mm/dd/yyyy"
          {...NO_KEYBOARD}
        />
      </NextDatePicker.DatePicker>
    </div>
  );
}
