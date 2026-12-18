// Hook for decorating Carbon DatePicker days with a pending indicator. Permanent.
//
// Why: When a kid looks at the chore calendar or reward shop calendar, days that have items
// waiting for a parent's approval in the Pending tab should have a red mark on the calendar popup.
// Carbon's DatePicker renders days as button.cds--date-picker__day elements with aria-label.
// A MutationObserver detects when the calendar popup opens or navigates months and sets
// data-pending="true" / .has-pending on matching day buttons.

import { useEffect, useRef } from 'react';

function toLocalYmd(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function useCalendarPendingMarks(pendingDates: string[] | undefined) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const dates = pendingDates ?? [];
    const pendingSet = new Set(dates);

    // Pre-calculate aria-label values for the pending dates in 'en' locale (e.g. "December 1, 2026")
    const pendingLabels = new Set(
      dates.map((ymd) => {
        const [year, month, day] = ymd.split('-').map(Number);
        if (!year || !month || !day) return '';
        return new Intl.DateTimeFormat('en', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        }).format(new Date(year, month - 1, day));
      }),
    );

    const updateMarks = () => {
      const days = el.querySelectorAll<HTMLButtonElement>('.cds--date-picker__day');
      days.forEach((btn) => {
        const label = btn.getAttribute('aria-label');
        let isPending = false;
        if (label) {
          if (pendingLabels.has(label)) {
            isPending = true;
          } else {
            const parsed = new Date(label);
            if (!isNaN(parsed.getTime()) && pendingSet.has(toLocalYmd(parsed))) {
              isPending = true;
            }
          }
        }
        // Only write when something changes. The observer watches `class`, so an unconditional
        // write here would trigger the observer again and loop forever (freezing the tab).
        if (isPending && !btn.classList.contains('has-pending')) {
          btn.setAttribute('data-pending', 'true');
          btn.classList.add('has-pending');
        } else if (!isPending && btn.classList.contains('has-pending')) {
          btn.removeAttribute('data-pending');
          btn.classList.remove('has-pending');
        }
      });
    };

    updateMarks();

    const observer = new MutationObserver(updateMarks);
    observer.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label', 'class'],
    });

    return () => observer.disconnect();
  }, [pendingDates]);

  return containerRef;
}
