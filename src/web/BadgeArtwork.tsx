// Custom illustrated enamel-pin badge renderer and visual picker for Achievements & Challenges.
// Permanent.
//
// Why this exists: keeps custom badge artwork rendering (with locked/claimable/earned states and
// graceful Carbon-icon fallback) and the parent artwork gallery picker in one reusable module.
import { Calendar, Trophy } from '@carbon/icons-react';
import { IconButton } from '@carbon/react';
import { IconBadge } from './IconBadge';
import { BADGE_ART_CHOICES, resolveBadgeArt, type BadgeArtChoice } from './badgeArt';
import { iconChoice } from './icons';

export type BadgeMedallionSize = 'sm' | 'md' | 'lg' | 'showcase';
export type BadgeMedallionState = 'locked' | 'claimable' | 'earned';

const FALLBACK_ICON_PX: Record<BadgeMedallionSize, number> = {
  sm: 20,
  md: 24,
  lg: 32,
  showcase: 48,
};

/**
 * Renders a badge's custom illustrated artwork when available (as a crisp medallion styled for its
 * locked/claimable/earned state), or falls back to the stored Carbon icon / default icon.
 */
export function BadgeMedallion({
  icon,
  title,
  seasonLabel,
  endsOn,
  size = 'md',
  state = 'earned',
  fallback = 'trophy',
}: {
  icon?: string | null;
  title?: string | null;
  seasonLabel?: string | null;
  endsOn?: string | null;
  size?: BadgeMedallionSize;
  state?: BadgeMedallionState;
  fallback?: 'trophy' | 'calendar' | 'none';
}) {
  const art = resolveBadgeArt({ icon, title, seasonLabel, endsOn });
  if (art) {
    return (
      <span className={`badge-art-frame badge-art-${size} badge-art-${state}`} aria-hidden="true">
        <img src={art.src} alt="" className="badge-art-img" loading="lazy" decoding="async" />
      </span>
    );
  }

  const iconPx = FALLBACK_ICON_PX[size];
  if (iconChoice(icon)) {
    return <IconBadge iconKey={icon ?? null} size={iconPx} />;
  }
  if (fallback === 'calendar') return <Calendar size={iconPx} aria-hidden="true" />;
  if (fallback === 'trophy') return <Trophy size={iconPx} aria-hidden="true" />;
  return null;
}

/**
 * Visual gallery picker for attaching custom illustrated badge artwork to a challenge or badge.
 * Clicking an already-selected badge clears it so the item falls back to a standard Carbon icon.
 */
export function BadgeArtPicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (key: string | null) => void;
}) {
  const groups = new Map<string, BadgeArtChoice[]>();
  for (const choice of BADGE_ART_CHOICES) {
    const list = groups.get(choice.group) ?? [];
    list.push(choice);
    groups.set(choice.group, list);
  }

  return (
    <fieldset className="chip-group">
      <legend className="cds--label">Custom badge artwork (optional)</legend>
      <div className="badge-art-picker-groups">
        {[...groups.entries()].map(([groupName, items]) => (
          <div key={groupName} className="badge-art-picker-group">
            <span className="badge-art-picker-heading">{groupName}</span>
            <div className="badge-art-picker-grid">
              {items.map((item) => {
                const selected = value === item.key;
                return (
                  <IconButton
                    key={item.key}
                    label={item.label}
                    kind="ghost"
                    size="lg"
                    align="bottom"
                    isSelected={selected}
                    aria-pressed={selected}
                    className="badge-art-picker-btn"
                    onClick={() => onChange(selected ? null : item.key)}
                  >
                    <img
                      src={item.src}
                      alt=""
                      className="badge-art-picker-thumb"
                      loading="lazy"
                      decoding="async"
                    />
                  </IconButton>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}
