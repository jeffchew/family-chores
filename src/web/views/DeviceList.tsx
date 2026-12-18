// Reusable table of signed-in devices with a sign-out button per device. Permanent.
// Why it exists: both "My devices" (own sessions) and a parent's view of someone else's
// devices need the same table, so the table is shared and the caller supplies the data and
// the revoke action.
// Run by: MyDevices.tsx and People.tsx.

import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from '@carbon/react';
import type { Device } from '../api';

/** Formats Unix seconds as a local date and time. */
function when(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

/**
 * Lists devices. The device this browser is using is marked "This device" and has no sign-out
 * button here, because signing out of the current device is the header's Sign out button.
 */
export function DeviceList({
  devices,
  onRevoke,
}: {
  devices: Device[];
  onRevoke: (id: string) => void;
}) {
  return (
    <TableContainer>
      <div className="table-scroll">
        <Table aria-label="Signed-in devices">
          <TableHead>
            <TableRow>
              <TableHeader>Device</TableHeader>
              <TableHeader>Last used</TableHeader>
              <TableHeader>Action</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {devices.map((d) => (
              <TableRow key={d.id}>
                <TableCell>
                  {d.deviceLabel}
                  {d.current ? ' (This device)' : ''}
                </TableCell>
                <TableCell>{when(d.lastSeenAt)}</TableCell>
                <TableCell>
                  {!d.current && (
                    <Button kind="danger--ghost" size="sm" onClick={() => onRevoke(d.id)}>
                      Sign out
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </TableContainer>
  );
}
