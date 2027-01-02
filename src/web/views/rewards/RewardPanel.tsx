// Add or edit reward side panel, parents only. Permanent.
// Why it exists: one panel with one form makes and edits a whole reward: name, optional photo or
// icon, price, repeatable daily limit or one-time purchase mode, sound, and which kids may buy it
// (ADR 0010, ADR 0044). It slides in from the side so the reward list stays in view behind it, the
// same as the chore panel.
// Run by: Rewards.tsx, which remounts it (new `key`) for each reward so its fields start fresh.
// The Worker validates everything again (adminRewards.ts), so this form only guides the parent
// and turns the Worker's error codes into plain messages.

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  Button,
  ContentSwitcher,
  InlineLoading,
  InlineNotification,
  NumberInput,
  Select,
  SelectItem,
  SelectableTag,
  SidePanel,
  Stack,
  Switch,
  TextInput,
} from '@carbon/react';
import { Paste, TrashCan, Upload } from '@carbon/icons-react';
import {
  api,
  ApiError,
  deleteRewardImage,
  rewardImageUrl,
  uploadRewardImage,
  type Person,
  type Reward,
} from '../../api';
import { LazyViewErrorBoundary } from '../../components/AppErrorBoundary';
import { formatDollars, parseDollars } from '../../lib/format';
import { IconPicker } from '../../components/IconPicker';
import { normalizeSoundKey, playSound, RANDOM_SOUND, SOUND_CHOICES } from '../../lib/sounds';

// Lazy-loaded so `react-easy-crop` only downloads when a parent attaches a photo.
const RewardImageCropModal = lazy(() =>
  import('./RewardImageCropModal').then((m) => ({ default: m.RewardImageCropModal })),
);

// Quick prices in cents. The text box below them takes any other price up to $10,000.00.
const PRICE_PRESETS = [100, 200, 500, 1000, 2000];
const MAX_REWARD_PRICE_CENTS = 1_000_000;

interface Props {
  // Null means a new reward. A reward means edit it.
  reward: Reward | null;
  // Active kids, so a parent or a deactivated kid can never be picked.
  kids: Person[];
  // When true, photo uploads are disabled (ADR 0037). Icons still work normally.
  isDemo?: boolean;
  onClose: () => void;
  // Edit mode only. Asks the list to archive this reward (it closes the panel and confirms).
  onArchive: () => void;
  // Called after a successful save so the list can reload.
  onSaved: () => void;
}

// Plain message for each error code the reward endpoints can send.
function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'invalid_kid') return 'One of the kids cannot get rewards. Refresh and try.';
    if (err.code === 'not_found') return 'That reward no longer exists.';
    if (err.code === 'too_large')
      return 'That photo is too large. Try cropping tighter or another image.';
    if (err.code === 'unsupported_type') return 'Please choose a JPEG, PNG, or WebP image.';
    if (err.code === 'demo_uploads_disabled') {
      return 'Photo uploads are disabled in demo mode.';
    }
  }
  return 'Could not save that reward. Check the name and price.';
}

// Adds or removes one value from a list. Used for the kid chips.
function toggle<T>(list: T[], value: T, on: boolean): T[] {
  return on ? [...list, value] : list.filter((v) => v !== value);
}

/** Extracts the first image File from a ClipboardEvent's DataTransfer, or null when none. */
function imageFromDataTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null;
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (const file of Array.from(dt.files ?? [])) {
    if (file.type.startsWith('image/')) return file;
  }
  return null;
}

/** Side panel with the whole reward form and Save and Cancel buttons. */
export function RewardPanel({ reward, kids, isDemo = false, onClose, onArchive, onSaved }: Props) {
  const [title, setTitle] = useState(reward?.title ?? '');
  const [icon, setIcon] = useState<string | null>(reward?.icon ?? null);
  const [sound, setSound] = useState<string | null>(normalizeSoundKey(reward?.sound));
  const [dollars, setDollars] = useState(reward ? (reward.priceCents / 100).toFixed(2) : '');
  const [oneTime, setOneTime] = useState(reward?.oneTime ?? false);
  const [limit, setLimit] = useState(reward?.dailyLimit ?? 1);
  const [kidIds, setKidIds] = useState<number[]>(reward?.kids.map((k) => k.id) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Reward photo state: raw file waiting in the cropper, compressed blob ready to upload on Save,
  // or a flag to delete an existing saved photo on Save.
  const [croppingFile, setCroppingFile] = useState<File | null>(null);
  const [pendingBlob, setPendingBlob] = useState<Blob | null>(null);
  const [removeExistingPhoto, setRemoveExistingPhoto] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // If creating a new reward succeeds but its photo upload fails, remember the created id so a
  // retry updates that reward instead of creating a duplicate.
  const createdRewardId = useRef<number | null>(null);

  const pendingPreviewUrl = useMemo(
    () => (pendingBlob ? URL.createObjectURL(pendingBlob) : null),
    [pendingBlob],
  );
  useEffect(() => {
    if (!pendingPreviewUrl) return;
    return () => URL.revokeObjectURL(pendingPreviewUrl);
  }, [pendingPreviewUrl]);

  const pickPhotoFile = useCallback((file: File) => {
    if (!file.type.startsWith('image/')) {
      setPhotoError('Please choose a JPEG, PNG, or WebP image.');
      return;
    }
    setPhotoError(null);
    setCroppingFile(file);
  }, []);

  // Panel-wide clipboard paste: pressing Cmd+V / Ctrl+V with a copied image (for example "Copy
  // image" from Amazon) opens the crop modal straight away without blocking normal text paste.
  useEffect(() => {
    if (croppingFile !== null || isDemo) return;
    function handleWindowPaste(e: ClipboardEvent) {
      const file = imageFromDataTransfer(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      pickPhotoFile(file);
    }
    window.addEventListener('paste', handleWindowPaste);
    return () => window.removeEventListener('paste', handleWindowPaste);
  }, [croppingFile, isDemo, pickPhotoFile]);

  const canReadClipboard =
    typeof navigator !== 'undefined' && typeof navigator.clipboard?.read === 'function';

  async function pasteFromClipboard() {
    if (!canReadClipboard) return;
    setPhotoError(null);
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find((t) => t.startsWith('image/'));
        if (imageType) {
          const blob = await item.getType(imageType);
          const ext = imageType.split('/')[1] || 'png';
          pickPhotoFile(new File([blob], `pasted.${ext}`, { type: imageType }));
          return;
        }
      }
      setPhotoError(
        'No image found on the clipboard. Right-click an image and choose "Copy image" first.',
      );
    } catch {
      setPhotoError(
        'Could not read the clipboard. Try pressing Ctrl+V / Cmd+V or uploading a file.',
      );
    }
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    if (!dragging) setDragging(true);
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragging(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = imageFromDataTransfer(e.dataTransfer);
    if (file) pickPhotoFile(file);
    else setPhotoError('Drop a JPEG, PNG, or WebP image file.');
  }

  const existingPhotoUrl =
    !removeExistingPhoto && reward ? rewardImageUrl(reward.id, reward.imageVersion) : null;
  const activePhotoUrl = pendingPreviewUrl ?? existingPhotoUrl;
  const hasPhoto = activePhotoUrl !== null;

  const cents = parseDollars(dollars);

  // Checks the form, then creates or replaces the reward (and uploads or removes its photo).
  const inFlight = useRef(false);
  async function save() {
    if (inFlight.current) return;
    setError(null);
    if (title.trim() === '') return setError('Enter a name for the reward.');
    if (cents === null || cents < 1 || cents > MAX_REWARD_PRICE_CENTS) {
      return setError('Enter the price as dollars, for example 2.50. The most is $10,000.00.');
    }
    if (!oneTime && (!Number.isInteger(limit) || limit < 1 || limit > 50)) {
      return setError('Limit must be a whole number from 1 to 50.');
    }
    if (kidIds.length === 0) return setError('Pick at least one kid.');

    // The description is not on this form, so an edit sends back what was there.
    const body = {
      title: title.trim(),
      description: reward?.description ?? '',
      priceCents: cents,
      dailyLimit: oneTime ? 1 : limit,
      oneTime,
      icon,
      sound,
      kidIds,
    };
    inFlight.current = true;
    setSaving(true);
    try {
      const targetId = reward?.id ?? createdRewardId.current;
      let savedId: number;
      if (targetId !== null) {
        await api('PUT', `/api/admin/rewards/${targetId}`, body);
        savedId = targetId;
      } else {
        const res = await api<{ id: number }>('POST', '/api/admin/rewards', body);
        savedId = res.id;
        createdRewardId.current = savedId;
      }

      if (pendingBlob) {
        await uploadRewardImage(savedId, pendingBlob);
      } else if (removeExistingPhoto && reward?.imageVersion != null) {
        await deleteRewardImage(savedId);
      }
      onSaved();
    } catch (err) {
      setError(messageFor(err));
      inFlight.current = false;
      setSaving(false);
    }
  }

  // Enter in a text box saves, like a form would.
  function saveOnEnter(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'text') {
      e.preventDefault();
      void save();
    }
  }

  return (
    <>
      <SidePanel
        open
        size="md"
        title={reward ? 'Edit reward' : 'Add reward'}
        onRequestClose={onClose}
        preventCloseOnClickOutside
        includeOverlay
        // SidePanel's ActionSet renders each button's text from `label` (it ignores `children`).
        actions={[
          {
            kind: 'primary',
            label: saving ? 'Saving' : 'Save',
            disabled: saving,
            onClick: () => void save(),
          },
          { kind: 'secondary', label: 'Cancel', onClick: onClose },
        ]}
      >
        <Stack gap={6} onKeyDown={saveOnEnter}>
          {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

          <TextInput
            id="reward-title"
            labelText="Name"
            value={title}
            maxLength={80}
            onChange={(e) => setTitle(e.target.value)}
          />

          {/* Photo upload / drag-and-drop / clipboard paste (ADR 0044). Disabled in demo mode (ADR 0037). */}
          {isDemo ? (
            <InlineNotification
              kind="info"
              lowContrast
              hideCloseButton
              title="Photo uploads are disabled in demo mode."
              subtitle="Choose a Carbon icon below instead."
            />
          ) : (
            <fieldset className="chip-group">
              <legend className="cds--label">Photo (optional)</legend>
              {photoError && (
                <InlineNotification
                  className="reward-photo-error"
                  kind="error"
                  lowContrast
                  hideCloseButton
                  title={photoError}
                />
              )}
              <div
                className={`reward-photo-box${dragging ? ' reward-photo-box--dragging' : ''}`}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <input
                  ref={fileInputRef}
                  id="reward-photo-file"
                  className="avatar-file-input"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) pickPhotoFile(file);
                  }}
                />
                {hasPhoto ? (
                  <div className="reward-photo-current">
                    <span className="reward-media reward-media-size-lg">
                      <img className="reward-media-img" src={activePhotoUrl} alt="Reward preview" />
                    </span>
                    <div className="reward-photo-actions">
                      <Button
                        kind="tertiary"
                        size="sm"
                        renderIcon={Upload}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        Replace photo
                      </Button>
                      {canReadClipboard && (
                        <Button
                          kind="tertiary"
                          size="sm"
                          renderIcon={Paste}
                          onClick={() => void pasteFromClipboard()}
                        >
                          Paste image
                        </Button>
                      )}
                      <Button
                        kind="ghost"
                        size="sm"
                        renderIcon={TrashCan}
                        onClick={() => {
                          setPendingBlob(null);
                          setRemoveExistingPhoto(true);
                          setPhotoError(null);
                        }}
                      >
                        Remove photo
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="reward-photo-empty">
                    <p className="chore-meta">
                      Upload a photo, drag one here, or paste a copied image (Ctrl+V / Cmd+V).
                      Replaces the icon in the shop.
                    </p>
                    <div className="reward-photo-actions">
                      <Button
                        kind="tertiary"
                        size="sm"
                        renderIcon={Upload}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        Upload photo
                      </Button>
                      {canReadClipboard && (
                        <Button
                          kind="tertiary"
                          size="sm"
                          renderIcon={Paste}
                          onClick={() => void pasteFromClipboard()}
                        >
                          Paste image
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </fieldset>
          )}

          <IconPicker value={icon} onChange={setIcon} />

          {/* Parents only: the kid never picks the sound. Play lets a parent hear it before saving. */}
          <div>
            <Select
              id="reward-sound"
              labelText="Sound when bought"
              helperText="Plays on the kid's screen when they ask to buy this."
              value={sound ?? ''}
              onChange={(e) => setSound(e.target.value === '' ? null : e.target.value)}
            >
              <SelectItem value="" text="No sound" />
              <SelectItem value={RANDOM_SOUND} text="Random" />
              {SOUND_CHOICES.map((choice) => (
                <SelectItem key={choice.key} value={choice.key} text={choice.label} />
              ))}
            </Select>
            {sound && (
              <Button kind="ghost" size="sm" onClick={() => playSound(sound)}>
                Play sound
              </Button>
            )}
          </div>

          <fieldset className="chip-group">
            <legend className="cds--label">Price</legend>
            <div className="chip-row">
              {PRICE_PRESETS.map((preset) => (
                <SelectableTag
                  key={preset}
                  text={formatDollars(preset)}
                  selected={cents === preset}
                  onChange={() => setDollars((preset / 100).toFixed(2))}
                />
              ))}
            </div>
          </fieldset>
          <TextInput
            id="reward-price"
            labelText="Custom price in dollars"
            helperText="Taken from the kid's balance when they buy it. Up to $10,000.00."
            inputMode="decimal"
            value={dollars}
            onChange={(e) => setDollars(e.target.value)}
          />

          {/* Purchase frequency: repeatable (daily cap) vs one-time per kid (ADR 0044). */}
          <fieldset className="chip-group">
            <legend className="cds--label">Purchase type</legend>
            <ContentSwitcher
              size="md"
              selectedIndex={oneTime ? 1 : 0}
              onChange={({ index }) => setOneTime(index === 1)}
            >
              <Switch name="repeatable" text="Repeatable" />
              <Switch name="one-time" text="One-time purchase" />
            </ContentSwitcher>
          </fieldset>

          {oneTime ? (
            <p className="chore-meta">
              Each assigned kid can buy this once. If a pending request is cancelled or refused,
              they can ask again.
            </p>
          ) : (
            <NumberInput
              id="reward-limit"
              label="Times per day"
              helperText="How many times each kid can buy this in one day."
              min={1}
              max={50}
              step={1}
              value={limit}
              onChange={(_, state) => setLimit(Number(state.value))}
            />
          )}

          <fieldset className="chip-group">
            <legend className="cds--label">Kids</legend>
            {kids.length === 0 && <p>No active kids yet. Add one in Manage people.</p>}
            <div className="chip-row">
              {kids.map((kid) => (
                <SelectableTag
                  key={kid.id}
                  text={kid.displayName}
                  selected={kidIds.includes(kid.id)}
                  onChange={(on: boolean) => setKidIds(toggle(kidIds, kid.id, on))}
                />
              ))}
            </div>
          </fieldset>

          {/* Archive sits at the bottom, away from Save, and only when editing an existing reward. */}
          {reward && (
            <div>
              <Button kind="danger--tertiary" size="md" onClick={onArchive}>
                Archive
              </Button>
            </div>
          )}
        </Stack>
      </SidePanel>

      {croppingFile && (
        <LazyViewErrorBoundary
          title="Could not open photo cropper."
          offlineTitle="Editing a photo needs a connection."
          backLabel="Close"
          onBack={() => setCroppingFile(null)}
          overlay
          overlayLabel="Adjust reward photo"
        >
          <Suspense fallback={<InlineLoading description="Opening photo cropper" />}>
            <RewardImageCropModal
              file={croppingFile}
              onClose={() => setCroppingFile(null)}
              onDone={(blob) => {
                setCroppingFile(null);
                setPendingBlob(blob);
                setRemoveExistingPhoto(false);
              }}
            />
          </Suspense>
        </LazyViewErrorBoundary>
      )}
    </>
  );
}
