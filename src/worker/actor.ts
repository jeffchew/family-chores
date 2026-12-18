// The `Actor` type. Permanent. Part of the authorization design in ADR 0003.
//
// Why it exists: every request that gets past sign-in is made by exactly one person. The
// server works out who that is from the session cookie (never from anything the client sends in
// the URL or body) and passes this object to the code that reads or writes data. Repository
// functions take an Actor so they can add "WHERE kid_id = actor.id" themselves, which is how a
// kid is prevented from reaching a sibling's rows even if a route has a bug.

// The two kinds of people in the household. Matches the CHECK constraint on users.role.
export type Role = 'parent' | 'kid';

// Who is making the current request, as established by their session.
export interface Actor {
  // users.id of the signed-in person.
  id: number;
  role: Role;
  // Shown in the UI ("Signed in as ...").
  displayName: string;
}
