// "Chores" view, parents only. Permanent. The chore builder's list: search it, add a chore, and
// edit or archive any chore (spec section 5.2a, ADR 0008).
// Why it exists: parents define chores here, and kids only see the result on My chores. The
// form itself lives in ChorePanel.tsx, which slides in from the side. Each chore is a preview Card.
// Run by: App.tsx when the signed-in role is parent. The Worker enforces the role as well
// (requireRole), so hiding this view is a convenience, not the security.

import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  IconButton,
  InlineLoading,
  InlineNotification,
  Modal,
  Search,
  Tag,
} from '@carbon/react';
import { Edit } from '@carbon/icons-react';
import { Card } from '../Card';
import { IconBadge } from '../IconBadge';
import { iconChoice } from '../icons';
import { api, type Chore, type Person } from '../api';
import { choreCategoryMeta } from '../categories';
import { describeCadence, formatDate, formatDollars, formatTierPriceRange } from '../format';
import { ChorePanel } from './ChorePanel';

// Wording for a chore's schedule in the list, for example "Mon, Wed, Fri" or "One time, due Nov 30".
function scheduleText(chore: Chore): string {
  if (chore.kind === 'adhoc') {
    return chore.dueOn ? `One time, due ${formatDate(chore.dueOn)}` : 'One time';
  }
  return describeCadence(chore.cadence);
}

// Compact teal tag labels for a chore's weekly streak goal on the parent chore card. Splitting
// multi-kid summaries into separate tags keeps each chip inside Carbon Tag's 208 px max-width so
// per-kid bonuses never truncate behind an ellipsis tooltip.
function habitSummaryTags(chore: Chore, sortedKids: Chore['kids']): string[] {
  const isWeekly = chore.weeklyTargetDays != null;
  const isMonthly = !isWeekly && chore.monthlyTargetWeeks != null;
  if (!isWeekly && !isMonthly) return [];
  const targetPrefix = isWeekly
    ? `${chore.weeklyTargetDays}d/wk`
    : chore.monthlyTargetWeeks === 0
      ? 'Every wk/mo'
      : `${chore.monthlyTargetWeeks} wks/mo`;
  const habitKids = sortedKids.filter((k) => k.habitEnabled !== false);
  const kidBonus = (k: Chore['kids'][number]) => k.weeklyBonusCents ?? chore.weeklyBonusCents ?? 0;
  const isSubset =
    sortedKids.length > 1 && habitKids.length > 0 && habitKids.length < sortedKids.length;
  const firstBonus = habitKids[0] ? kidBonus(habitKids[0]) : (chore.weeklyBonusCents ?? 0);
  const hasDifferentBonuses =
    habitKids.length > 1 && habitKids.some((k) => kidBonus(k) !== firstBonus);

  if (hasDifferentBonuses) {
    return [
      targetPrefix,
      ...habitKids.map((k) => {
        const b = kidBonus(k);
        return b > 0 ? `${k.name} +${formatDollars(b)}` : k.name;
      }),
    ];
  }
  if (isSubset && habitKids.length > 1) {
    const base = firstBonus > 0 ? `${targetPrefix} · +${formatDollars(firstBonus)}` : targetPrefix;
    return [base, ...habitKids.map((k) => k.name)];
  }
  const parts = [targetPrefix];
  if (isSubset) parts.push(habitKids.map((k) => k.name).join(', '));
  if (firstBonus > 0) parts.push(`+${formatDollars(firstBonus)}`);
  return [parts.join(' · ')];
}

// What the side panel is doing. Null = closed, 'new' = adding, a chore = editing it.
type PanelState = null | 'new' | Chore;

/** Searchable chore list with Add, Edit and Archive. */
export function Chores() {
  const [chores, setChores] = useState<Chore[] | null>(null);
  const [kids, setKids] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [panel, setPanel] = useState<PanelState>(null);
  // The chore waiting for "are you sure" before it is archived.
  const [archiving, setArchiving] = useState<Chore | null>(null);

  // Loads the chores and the kids together so the list and the form never disagree.
  const load = useCallback(async () => {
    try {
      const [c, p] = await Promise.all([
        api<{ chores: Chore[] }>('GET', '/api/admin/chores'),
        api<{ people: Person[] }>('GET', '/api/admin/people'),
      ]);
      setChores(c.chores);
      setKids(p.people.filter((x) => x.role === 'kid' && x.active));
    } catch {
      setError('Could not load chores. Try again.');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Archives the chosen chore. Archiving keeps history. Kids stop seeing it straight away.
  async function archive() {
    if (!archiving) return;
    setError(null);
    try {
      await api('POST', `/api/admin/chores/${archiving.id}/archive`);
      setArchiving(null);
      await load();
    } catch {
      setArchiving(null);
      setError('Could not archive that chore.');
    }
  }

  if (chores === null) {
    return (
      <section>
        <h1>Chores</h1>
        {error ? (
          <InlineNotification kind="error" lowContrast hideCloseButton title={error} />
        ) : (
          <InlineLoading description="Loading chores" />
        )}
      </section>
    );
  }

  const needle = query.trim().toLowerCase();
  // A to Z by title, ignoring case, so a parent finds a chore by name (roadmap request). The API
  // still sends newest first; the order is a screen choice, so the Worker and its test stay as is.
  const shown = chores
    .filter((c) => c.title.toLowerCase().includes(needle))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));

  return (
    <section>
      <div className="section-header">
        <h1>Chores</h1>
        <Button kind="primary" size="md" onClick={() => setPanel('new')}>
          Add chore
        </Button>
      </div>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

      <Search
        size="lg"
        labelText="Search chores"
        placeholder="Search chores"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onClear={() => setQuery('')}
      />

      {chores.length === 0 ? (
        <p className="chore-empty">No chores yet. Add the first one.</p>
      ) : shown.length === 0 ? (
        <p className="chore-empty">No chores match that search.</p>
      ) : (
        <div className="card-list">
          {shown.map((chore) => {
            const cat = choreCategoryMeta(chore.category);
            const sortedKids = [...chore.kids].sort((a, b) =>
              a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
            );
            const kidPrice = (k: Chore['kids'][number]) => k.valueCents ?? chore.valueCents;
            const firstPrice = sortedKids[0] ? kidPrice(sortedKids[0]) : chore.valueCents;
            const hasTiers = Boolean(chore.tiers && chore.tiers.length >= 2);
            const hasDifferentPrices =
              !hasTiers &&
              sortedKids.length > 1 &&
              sortedKids.some((k) => kidPrice(k) !== firstPrice);
            const habitTags = habitSummaryTags(chore, sortedKids);
            return (
              <Card key={chore.id}>
                {/* Edit opens the side panel. Archive lives at the bottom of that panel. */}
                <Card.Header
                  actions={
                    <Card.Actions>
                      <Card.Action>
                        <IconButton
                          kind="ghost"
                          size="sm"
                          label={`Edit ${chore.title}`}
                          align="left"
                          onClick={() => setPanel(chore)}
                        >
                          <Edit />
                        </IconButton>
                      </Card.Action>
                    </Card.Actions>
                  }
                >
                  <Card.Title
                    titleMedia={
                      iconChoice(chore.icon) ? <IconBadge iconKey={chore.icon} /> : undefined
                    }
                    description={scheduleText(chore)}
                  >
                    {chore.title}
                  </Card.Title>
                </Card.Header>
                {/* The kids and the value get their own row so a long schedule never crowds them. */}
                <Card.Body>
                  <div className="card-meta">
                    {hasTiers && chore.tiers ? (
                      <>
                        <Tag type="gray" size="sm" className="chore-price">
                          {formatTierPriceRange(chore.tiers)}
                        </Tag>
                        <Tag type="cyan" size="sm">
                          {chore.tiers.length} sizes
                        </Tag>
                      </>
                    ) : hasDifferentPrices ? (
                      sortedKids.map((k) => (
                        <Tag key={k.id} type="gray" size="sm" className="chore-price">
                          {k.name} · {formatDollars(kidPrice(k))}
                        </Tag>
                      ))
                    ) : (
                      <Tag type="gray" size="sm" className="chore-price">
                        {formatDollars(firstPrice)}
                      </Tag>
                    )}
                    {cat && (
                      <Tag type={cat.tagType} size="sm">
                        {cat.label}
                      </Tag>
                    )}
                    {chore.requireNote && (
                      <Tag type="outline" size="sm">
                        Note required
                      </Tag>
                    )}
                    {habitTags.map((label, idx) => (
                      <Tag key={`${idx}-${label}`} type="teal" size="sm">
                        {label}
                      </Tag>
                    ))}
                    {!hasDifferentPrices && (
                      <span className="chore-meta">
                        {sortedKids.length > 0
                          ? sortedKids.map((k) => k.name).join(' and ')
                          : 'No kids yet'}
                      </span>
                    )}
                  </div>
                </Card.Body>
              </Card>
            );
          })}
        </div>
      )}

      {panel !== null && (
        <ChorePanel
          // A new key per chore so the form fields start from that chore, not the last one.
          key={panel === 'new' ? 'new' : panel.id}
          chore={panel === 'new' ? null : panel}
          kids={kids}
          onClose={() => setPanel(null)}
          // Close the panel first, then ask "are you sure", so the two layers never stack.
          onArchive={() => {
            if (panel !== 'new') setArchiving(panel);
            setPanel(null);
          }}
          onSaved={() => {
            setPanel(null);
            void load();
          }}
        />
      )}

      <Modal
        open={archiving !== null}
        danger
        size="xs"
        modalHeading="Archive this chore?"
        primaryButtonText="Archive"
        secondaryButtonText="Cancel"
        onRequestClose={() => setArchiving(null)}
        onRequestSubmit={() => void archive()}
      >
        <p>
          {archiving?.title} will disappear from the chore list and from the kids. History is kept.
        </p>
      </Modal>
    </section>
  );
}
