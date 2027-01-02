// "Rewards" view, parents only. Permanent. The reward list: search it, add a reward, edit or
// archive any reward, and open or close each kid's shop (ADRs 0010 and 0011, spec section 5.7).
// Why it exists: parents decide what kids can spend money on here. Kids only see the result on
// the Shop screen. The form itself lives in RewardPanel.tsx, which slides in from the side. Each reward is a preview Card.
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
  Toggle,
} from '@carbon/react';
import { Edit } from '@carbon/icons-react';
import { Card } from '../../components/Card';
import { hasRewardMedia, hasRewardPhoto, RewardMedia } from '../../components/RewardMedia';
import { api, type KidShop, type Person, type Reward } from '../../api';
import { formatDollars } from '../../lib/format';
import { RewardPanel } from './RewardPanel';

// What the side panel is doing. Null = closed, 'new' = adding, a reward = editing it.
type PanelState = null | 'new' | Reward;

/** Searchable reward list with Add, Edit, Archive and one shop switch per kid. */
export function Rewards({ isDemo = false }: { isDemo?: boolean }) {
  const [rewards, setRewards] = useState<Reward[] | null>(null);
  const [shops, setShops] = useState<KidShop[]>([]);
  const [kids, setKids] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [panel, setPanel] = useState<PanelState>(null);
  // The reward waiting for "are you sure" before it is archived.
  const [archiving, setArchiving] = useState<Reward | null>(null);

  // Loads the rewards and the kids together so the list and the form never disagree.
  const load = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([
        api<{ rewards: Reward[]; shops: KidShop[] }>('GET', '/api/admin/rewards'),
        api<{ people: Person[] }>('GET', '/api/admin/people'),
      ]);
      setRewards(r.rewards);
      setShops(r.shops);
      setKids(p.people.filter((x) => x.role === 'kid' && x.active));
    } catch {
      setError('Could not load rewards. Try again.');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Opens or closes one kid's shop. The switch moves only after the server confirms, so it never
  // shows a state that was not saved.
  async function changeShop(shop: KidShop, enabled: boolean) {
    setError(null);
    try {
      await api('PUT', `/api/admin/kids/${shop.kidId}/shop`, { enabled });
      setShops((all) => all.map((s) => (s.kidId === shop.kidId ? { ...s, enabled } : s)));
    } catch {
      setError(`Could not change ${shop.name}'s shop. Try again.`);
    }
  }

  // Archives the chosen reward. It leaves the shop straight away. Nothing is deleted.
  async function archive() {
    if (!archiving) return;
    setError(null);
    try {
      await api('POST', `/api/admin/rewards/${archiving.id}/archive`);
      setArchiving(null);
      await load();
    } catch {
      setArchiving(null);
      setError('Could not archive that reward.');
    }
  }

  if (rewards === null) {
    return (
      <section>
        <h1>Rewards</h1>
        {error ? (
          <InlineNotification kind="error" lowContrast hideCloseButton title={error} />
        ) : (
          <InlineLoading description="Loading rewards" />
        )}
      </section>
    );
  }

  const needle = query.trim().toLowerCase();
  const shown = rewards.filter((r) => r.title.toLowerCase().includes(needle));

  return (
    <section>
      <div className="section-header">
        <h1>Rewards</h1>
        <Button kind="primary" size="md" onClick={() => setPanel('new')}>
          Add reward
        </Button>
      </div>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

      {/* One switch per active kid, so one shop can close without the other. */}
      <div className="shop-switches">
        {shops.map((shop) => (
          <Toggle
            key={shop.kidId}
            id={`shop-${shop.kidId}`}
            labelText={`${shop.name}'s shop`}
            labelA="Closed"
            labelB="Open"
            toggled={shop.enabled}
            onToggle={(on: boolean) => void changeShop(shop, on)}
          />
        ))}
      </div>

      <Search
        size="lg"
        labelText="Search rewards"
        placeholder="Search rewards"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onClear={() => setQuery('')}
      />

      {rewards.length === 0 ? (
        <p className="chore-empty">No rewards yet. Add the first one.</p>
      ) : shown.length === 0 ? (
        <p className="chore-empty">No rewards match that search.</p>
      ) : (
        <div className="card-list">
          {shown.map((reward) => {
            const hasPhoto = hasRewardPhoto(reward.imageVersion);
            const description = reward.oneTime
              ? 'One-time purchase'
              : reward.dailyLimit === 1
                ? 'Once a day'
                : `Up to ${reward.dailyLimit} a day`;
            const actions = (
              <Card.Actions>
                <Card.Action>
                  <IconButton
                    kind="ghost"
                    size="sm"
                    label={`Edit ${reward.title}`}
                    align="left"
                    onClick={() => setPanel(reward)}
                  >
                    <Edit />
                  </IconButton>
                </Card.Action>
              </Card.Actions>
            );
            const body = (
              <Card.Body>
                <div className="card-meta">
                  <Tag type="gray" size="sm" className="chore-price">
                    {formatDollars(reward.priceCents)}
                  </Tag>
                  {reward.oneTime && (
                    <Tag type="purple" size="sm">
                      One-time
                    </Tag>
                  )}
                  {(reward.purchasedBy ?? []).map((entry) => (
                    <Tag
                      key={entry.kidId}
                      type={entry.status === 'approved' ? 'green' : 'blue'}
                      size="sm"
                    >
                      {entry.status === 'approved'
                        ? `Purchased by ${entry.name}`
                        : `Pending: ${entry.name}`}
                    </Tag>
                  ))}
                  <span className="chore-meta">
                    {reward.kids.length > 0
                      ? reward.kids.map((k) => k.name).join(' and ')
                      : 'No kids yet'}
                  </span>
                </div>
              </Card.Body>
            );
            return (
              <Card key={reward.id}>
                {/* Edit opens the side panel. Archive lives at the bottom of that panel. */}
                {hasPhoto ? (
                  <div className="reward-card-media-layout">
                    <div className="reward-card-photo-col">
                      <RewardMedia
                        rewardId={reward.id}
                        icon={reward.icon}
                        imageVersion={reward.imageVersion}
                        size="xl"
                      />
                    </div>
                    <div className="reward-card-content-col">
                      <Card.Header actions={actions}>
                        <Card.Title description={description}>{reward.title}</Card.Title>
                      </Card.Header>
                      {body}
                    </div>
                  </div>
                ) : (
                  <>
                    <Card.Header actions={actions}>
                      <Card.Title
                        titleMedia={
                          hasRewardMedia(reward.icon, reward.imageVersion) ? (
                            <RewardMedia
                              rewardId={reward.id}
                              icon={reward.icon}
                              imageVersion={reward.imageVersion}
                            />
                          ) : undefined
                        }
                        description={description}
                      >
                        {reward.title}
                      </Card.Title>
                    </Card.Header>
                    {body}
                  </>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {panel !== null && (
        <RewardPanel
          // A new key per reward so the form fields start from that reward, not the last one.
          key={panel === 'new' ? 'new' : panel.id}
          reward={panel === 'new' ? null : panel}
          kids={kids}
          isDemo={isDemo}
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
        modalHeading="Archive this reward?"
        primaryButtonText="Archive"
        secondaryButtonText="Cancel"
        onRequestClose={() => setArchiving(null)}
        onRequestSubmit={() => void archive()}
      >
        <p>{archiving?.title} will disappear from the shop. History is kept.</p>
      </Modal>
    </section>
  );
}
