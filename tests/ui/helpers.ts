// Helpers shared by the view tests in tests/ui (ADR 0039).
import { screen, within } from '@testing-library/react';

/**
 * The dialog that is open right now, or null. Carbon keeps every closed Modal in the page and only
 * adds `is-visible` to the open one (the same class `isBusyEditing` looks for), and happy-dom has
 * no CSS to hide the closed ones, so a plain `getByRole('dialog')` would find them all.
 */
export function openDialog(): HTMLElement | null {
  const modal = document.querySelector<HTMLElement>('.cds--modal.is-visible');
  return modal ? within(modal).getByRole('dialog') : null;
}

/** Buttons with this name that are not inside a Modal, so a closed dialog's buttons do not count. */
export function pageButtons(name: string | RegExp): HTMLElement[] {
  return screen.queryAllByRole('button', { name }).filter((b) => !b.closest('.cds--modal'));
}

/** The one button on the page (outside any Modal) with this name. */
export function pageButton(name: string | RegExp): HTMLButtonElement {
  const found = pageButtons(name);
  if (found.length !== 1) {
    throw new Error(`Expected one "${String(name)}" button on the page, found ${found.length}`);
  }
  return found[0] as HTMLButtonElement;
}

/** Calls of a mocked `api(method, ...)`. */
export function callsTo(mock: { mock: { calls: unknown[][] } }, method: string): unknown[][] {
  return mock.mock.calls.filter((c) => c[0] === method);
}

/** The Carbon card that holds this text, so a test can look at one card's buttons and amounts. */
export function cardOf(text: string | RegExp): HTMLElement {
  const card = screen.getByText(text).closest<HTMLElement>('.cds--card');
  if (!card) throw new Error(`"${String(text)}" is not inside a card`);
  return card;
}

/** For each card on the page in order, the first of `titles` that appears in it. */
export function cardOrder(titles: string[]): string[] {
  return Array.from(document.querySelectorAll('.cds--card')).map(
    (c) => titles.find((t) => c.textContent?.includes(t)) ?? '?',
  );
}
