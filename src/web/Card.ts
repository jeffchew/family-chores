// The Carbon preview Card, under its plain name.
// Why it exists: @carbon/react exports the preview Card as a namespace (`preview__Card`), so the
// component itself is `preview__Card.Card`. Re-exporting it once here keeps the views readable
// (`<Card>`, `<Card.Header>`) and gives one place to change when Carbon promotes it to stable.
// Run by: the Chores, Rewards, MyChores, Shop and Home views.

import { preview__Card } from '@carbon/react';

/** Carbon's preview Card with its parts attached: Card.Header, Card.Title, Card.Body, Card.Footer, Card.Actions and Card.Action. */
export const Card = preview__Card.Card;
