// Dialog to add a person or edit one, parents only. Permanent.
// Why one dialog: adding and editing ask for the same name and email, so they share the form.
// Adding also asks for a role. Editing does not, because a kid's chores and money belong to a kid.
// Run by: People.tsx. The Worker validates and enforces the role as well (requireRole).

import { useState } from 'react';
import { InlineNotification, Modal, Select, SelectItem, TextInput } from '@carbon/react';
import { api, ApiError, type Person, type Role } from '../../api';

/** `person` set means edit that person. Left out means add a new one. */
export function PersonModal({
  person,
  onClose,
  onDone,
}: {
  person?: Person;
  onClose: () => void;
  onDone: () => void;
}) {
  const [displayName, setDisplayName] = useState(person?.displayName ?? '');
  const [email, setEmail] = useState(person?.email ?? '');
  const [role, setRole] = useState<Role>('kid');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Same limits as the Worker (name 1 to 40 characters, an address with an @).
  const valid =
    displayName.trim().length >= 1 &&
    displayName.trim().length <= 40 &&
    /^\S+@\S+$/.test(email.trim());

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      if (person) {
        await api('PATCH', `/api/admin/people/${person.id}`, {
          displayName: displayName.trim(),
          email: email.trim(),
        });
      } else {
        await api('POST', '/api/admin/people', {
          displayName: displayName.trim(),
          email: email.trim(),
          role,
        });
      }
      onDone();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'email_taken'
          ? 'That email is already in use.'
          : 'Could not save that person. Check the name and email.',
      );
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="sm"
      modalHeading={person ? `Edit ${person.displayName}` : 'Add a person'}
      primaryButtonText={person ? 'Save' : 'Add person'}
      secondaryButtonText="Cancel"
      primaryButtonDisabled={!valid || saving}
      onRequestClose={onClose}
      onRequestSubmit={() => void submit()}
    >
      {error && (
        <InlineNotification
          className="adjust-error"
          kind="error"
          lowContrast
          hideCloseButton
          title={error}
        />
      )}
      <TextInput
        id="person-name"
        labelText="Name"
        value={displayName}
        maxLength={40}
        onChange={(e) => setDisplayName(e.target.value)}
      />
      <TextInput
        id="person-email"
        labelText="Email address"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      {!person && (
        <Select
          id="person-role"
          labelText="Role"
          value={role}
          onChange={(e) => setRole(e.target.value === 'parent' ? 'parent' : 'kid')}
        >
          <SelectItem value="kid" text="Kid" />
          <SelectItem value="parent" text="Parent" />
        </Select>
      )}
    </Modal>
  );
}
