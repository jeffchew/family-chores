// The icons a parent can pick for a chore, and later for a reward. Permanent.
// Why it exists: the owner wanted Carbon icons on chores and rewards (ADR 0009). The database
// stores only a short key such as "trash-can". This file is the one place that turns a key into
// a Carbon icon component, so a new icon is a one-line change here and never a migration.
// Run by: IconPicker.tsx (the picker), IconBadge.tsx (draws one), and the chore and reward screens.
// An unknown or missing key draws nothing, so an icon removed from this list never breaks a page.

import type { ComponentType } from 'react';
import {
  Book,
  Boot,
  Bottles_02,
  Cafe,
  Chemistry,
  Clean,
  Cookie,
  Cut,
  Education,
  Email,
  GameConsole,
  Gift,
  Home,
  Keyboard,
  Layers,
  Money,
  Music,
  NoodleBowl,
  PiggyBank,
  RainDrop,
  Recycle,
  Restaurant,
  RestaurantFine,
  ShoppingCart,
  SprayPaint,
  Star,
  Sustainability,
  Tag,
  TemperatureWater,
  Ticket,
  TrashCan,
  Trophy,
} from '@carbon/icons-react';

// The props of a Carbon icon that this app uses.
export type IconComponent = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;

export interface IconChoice {
  // What is stored in the database. Lower-case words joined with hyphens.
  key: string;
  // Plain name for the picker tooltip and screen readers.
  label: string;
  Icon: IconComponent;
}

// Everyday icons that suit house chores and kid rewards. Ordered roughly chores first.
export const ICON_CHOICES: IconChoice[] = [
  { key: 'trash-can', label: 'Trash can', Icon: TrashCan },
  { key: 'recycle', label: 'Recycle', Icon: Recycle },
  { key: 'sustainability', label: 'Compost', Icon: Sustainability },
  { key: 'clean', label: 'Clean', Icon: Clean },
  { key: 'spray-paint', label: 'Spray cleaner', Icon: SprayPaint },
  { key: 'rain-drop', label: 'Water drop', Icon: RainDrop },
  { key: 'bottles', label: 'Soap / bottles', Icon: Bottles_02 },
  { key: 'home', label: 'Home', Icon: Home },
  { key: 'email', label: 'Mail', Icon: Email },
  { key: 'layers', label: 'Folded laundry', Icon: Layers },
  { key: 'boot', label: 'Shoes', Icon: Boot },
  { key: 'tag', label: 'Jacket / tag', Icon: Tag },
  { key: 'cut', label: 'Shred / scissors', Icon: Cut },
  { key: 'restaurant', label: 'Meal', Icon: Restaurant },
  { key: 'restaurant-fine', label: 'Dishes', Icon: RestaurantFine },
  { key: 'noodle-bowl', label: 'Rice bowl', Icon: NoodleBowl },
  { key: 'temperature-water', label: 'Hot water', Icon: TemperatureWater },
  { key: 'cafe', label: 'Hot drink', Icon: Cafe },
  { key: 'book', label: 'Book', Icon: Book },
  { key: 'education', label: 'School', Icon: Education },
  { key: 'chemistry', label: 'Science / STEM', Icon: Chemistry },
  { key: 'keyboard', label: 'Typing', Icon: Keyboard },
  { key: 'music', label: 'Music', Icon: Music },
  { key: 'cookie', label: 'Cookie', Icon: Cookie },
  { key: 'game-console', label: 'Games', Icon: GameConsole },
  { key: 'star', label: 'Star', Icon: Star },
  { key: 'trophy', label: 'Trophy', Icon: Trophy },
  { key: 'gift', label: 'Gift', Icon: Gift },
  { key: 'ticket', label: 'Ticket', Icon: Ticket },
  { key: 'shopping-cart', label: 'Shopping', Icon: ShoppingCart },
  { key: 'money', label: 'Money', Icon: Money },
  { key: 'piggy-bank', label: 'Piggy bank', Icon: PiggyBank },
];

const ICON_BY_KEY = new Map<string, IconChoice>(ICON_CHOICES.map((c) => [c.key, c]));

// Looks a stored key up. Returns the choice, or undefined for a null or unknown key.
export function iconChoice(key: string | null | undefined): IconChoice | undefined {
  return key ? ICON_BY_KEY.get(key) : undefined;
}
