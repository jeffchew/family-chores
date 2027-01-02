// "Manage people" page, parents only. Permanent. Lists the household as cards, adds and edits a
// person in a dialog, sets or removes a person's profile image (ADR 0026), and shows a person's
// devices (with a sign-out per device) in a second dialog (spec section 5).
// Why cards: a table scrolled sideways on a phone. A card keeps the name and email readable and
// puts the two actions at the bottom.
// Why it exists: there is no self sign-up, so a parent is the only way a new person gets in.
// Run by: App.tsx, from "Manage people" in the side navigation, which only parents have. The Worker
// enforces the role as well (requireRole), so hiding the link is a convenience, not the security.
// Your own picture is changed under My settings, so your own card has no picture buttons.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, InlineLoading, InlineNotification, Modal, Tag } from '@carbon/react';
import { Avatar } from '../../components/Avatar';
import { Card } from '../../components/Card';
import { api, type Device, type Person } from '../../api';
import { AvatarPicker } from '../../components/AvatarPicker';
import { useAvatarEditor } from '../../components/AvatarEditor';
import { DeviceList } from '../../components/DeviceList';
import { PersonModal } from './PersonModal';

// What the add and edit dialog is doing: nothing, adding, or editing this person.
type Dialog = null | 'add' | Person;

/** Household cards plus the add and edit dialog plus the per-person devices dialog. */
export function People({
  meId,
  isDemo = false,
  onPeopleChanged,
}: {
  meId: number;
  isDemo?: boolean;
  /** Called after a person or avatar is added, edited, or removed so App refreshes View-as kids. */
  onPeopleChanged?: () => void;
}) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  // Whose devices dialog is open, and what the devices are.
  const [devicesOf, setDevicesOf] = useState<Person | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<{ people: Person[] }>('GET', '/api/admin/people');
      setPeople(data.people);
    } catch {
      setError('Could not load people. Try again.');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // After a save or removal the list is read again, which brings the new picture version.
  const avatars = useAvatarEditor(() => {
    void load();
    onPeopleChanged?.();
  });

  // Numbers every devices request, so only the newest answer is used. Without it, opening one
  // person's devices and then another's quickly could show the first person's list late.
  const devicesSeq = useRef(0);

  // Opens the devices dialog and loads that person's devices into it.
  async function showDevices(person: Person) {
    const seq = ++devicesSeq.current;
    setDevicesOf(person);
    setDevices(null);
    try {
      const data = await api<{ sessions: Device[] }>(
        'GET',
        `/api/admin/people/${person.id}/sessions`,
      );
      if (seq === devicesSeq.current) setDevices(data.sessions);
    } catch {
      if (seq !== devicesSeq.current) return;
      setDevicesOf(null);
      setError('Could not load devices.');
    }
  }

  async function revoke(person: Person, sessionId: string) {
    try {
      await api(
        'DELETE',
        `/api/admin/people/${person.id}/sessions/${encodeURIComponent(sessionId)}`,
      );
      await showDevices(person);
    } catch {
      setDevicesOf(null);
      setError('Could not sign that device out.');
    }
  }

  return (
    <section>
      <div className="section-header">
        <h1>Manage people</h1>
        {!isDemo && (
          <Button kind="primary" size="md" onClick={() => setDialog('add')}>
            Add a person
          </Button>
        )}
      </div>
      {isDemo && (
        <InlineNotification
          className="offline-notice"
          kind="info"
          lowContrast
          hideCloseButton
          title="Demo accounts are protected."
          subtitle="Adding, editing, and changing profile photos for household members are disabled in demo mode."
        />
      )}
      {error || avatars.error ? (
        <InlineNotification
          kind="error"
          lowContrast
          hideCloseButton
          title={error ?? avatars.error ?? ''}
        />
      ) : null}
      {people === null ? (
        !error && <InlineLoading description="Loading people" />
      ) : (
        <div className="card-list">
          {people.map((p) => (
            <Card key={p.id}>
              <Card.Header>
                <Card.Title description={p.email}>{p.displayName}</Card.Title>
              </Card.Header>
              <Card.Body>
                <div className="person-picture">
                  <Avatar person={p} size="lg" />
                  {!isDemo && p.id !== meId && (
                    <AvatarPicker
                      idPrefix={`person-${p.id}`}
                      size="sm"
                      hasPicture={p.avatarVersion !== null}
                      onFile={(file) => {
                        avatars.choose(file, `/api/admin/people/${p.id}/avatar`);
                      }}
                      onRemove={() => void avatars.remove(`/api/admin/people/${p.id}/avatar`)}
                    />
                  )}
                </div>
                <div className="card-meta">
                  <Tag size="sm" type="gray">
                    {p.role === 'parent' ? 'Parent' : 'Kid'}
                  </Tag>
                  {!p.active && (
                    <Tag size="sm" type="red">
                      Sign-in off
                    </Tag>
                  )}
                </div>
              </Card.Body>
              <Card.Footer>
                <Button kind="tertiary" size="sm" disabled={isDemo} onClick={() => setDialog(p)}>
                  Edit
                </Button>
                {/* Own devices live under My settings, which marks the current one. The admin
                    endpoint does not, so listing them here could sign you out by mistake. */}
                <Button
                  kind="tertiary"
                  size="sm"
                  disabled={p.id === meId}
                  onClick={() => void showDevices(p)}
                >
                  Devices
                </Button>
              </Card.Footer>
            </Card>
          ))}
        </div>
      )}

      {avatars.modal}

      {dialog !== null && (
        <PersonModal
          person={dialog === 'add' ? undefined : dialog}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            void load();
            onPeopleChanged?.();
          }}
        />
      )}

      {devicesOf !== null && (
        <Modal
          open
          passiveModal
          size="md"
          modalHeading={`Devices for ${devicesOf.displayName}`}
          onRequestClose={() => setDevicesOf(null)}
        >
          {devices === null ? (
            <InlineLoading description="Loading devices" />
          ) : devices.length === 0 ? (
            <p className="chore-empty">No devices are signed in.</p>
          ) : (
            <DeviceList devices={devices} onRevoke={(sid) => void revoke(devicesOf, sid)} />
          )}
        </Modal>
      )}
    </section>
  );
}
