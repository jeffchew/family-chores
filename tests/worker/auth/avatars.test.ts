// Tests for profile images: /api/me/avatar and /api/admin/people/:id/avatar. Permanent.
//
// Why: ADR 0026 lets anyone set their own picture and lets a parent set a kid's. The promises
// worth pinning are that the type is judged from the bytes (not the header), the size limit
// holds, a kid cannot touch another person's picture, and a changed picture changes the version
// the app puts in the image URL.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { app, call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

// The first bytes of each format, then padding. Only the magic bytes matter to the server.
function image(kind: 'webp' | 'jpeg' | 'png' | 'gif', size = 64): Uint8Array {
  const data = new Uint8Array(size);
  const head: Record<'webp' | 'jpeg' | 'png' | 'gif', number[]> = {
    webp: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
    jpeg: [0xff, 0xd8, 0xff, 0xe0],
    png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    gif: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  };
  data.set(head[kind]);
  return data;
}

const put = (path: string, as: Caller | undefined, data: Uint8Array, type = 'image/webp') =>
  call('PUT', path, { as, bytes: { data, type } });

describe('/api/me/avatar', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('starts empty, then saves, serves and replaces a picture', async () => {
    expect((await call('GET', '/api/me/avatar', { as: ava })).status).toBe(404);
    const before = (await (await call('GET', '/api/me', { as: ava })).json()) as {
      avatarVersion: number | null;
    };
    expect(before.avatarVersion).toBeNull();

    const sent = image('webp');
    const saved = await put('/api/me/avatar', ava, sent);
    expect(saved.status).toBe(200);
    const { avatarVersion } = (await saved.json()) as { avatarVersion: number };
    expect(avatarVersion).toBeGreaterThan(0);

    const unversioned = await call('GET', '/api/me/avatar', { as: ava });
    expect(unversioned.status).toBe(200);
    expect(unversioned.headers.get('Content-Type')).toBe('image/webp');
    expect(unversioned.headers.get('Cache-Control')).toBe('private, no-store');
    expect(unversioned.headers.get('Vary')).toBe('Cookie');
    expect(new Uint8Array(await unversioned.arrayBuffer())).toEqual(sent);

    const got = await call('GET', `/api/me/avatar?v=${avatarVersion}`, { as: ava });
    expect(got.status).toBe(200);
    expect(got.headers.get('Content-Type')).toBe('image/webp');
    expect(got.headers.get('Cache-Control')).toContain('max-age=31536000');
    expect(got.headers.get('Vary')).toBe('Cookie');
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(sent);

    const me = (await (await call('GET', '/api/me', { as: ava })).json()) as {
      avatarVersion: number;
    };
    expect(me.avatarVersion).toBe(avatarVersion);

    // Replacing with another format changes the stored type.
    expect((await put('/api/me/avatar', ava, image('png'), 'image/png')).status).toBe(200);
    const again = await call('GET', '/api/me/avatar', { as: ava });
    expect(again.headers.get('Content-Type')).toBe('image/png');
  });

  it('removes a picture', async () => {
    await put('/api/me/avatar', ava, image('jpeg'), 'image/jpeg');
    expect((await call('DELETE', '/api/me/avatar', { as: ava })).status).toBe(200);
    expect((await call('GET', '/api/me/avatar', { as: ava })).status).toBe(404);
  });

  it('keeps each person own picture to themselves', async () => {
    await put('/api/me/avatar', ava, image('webp'));
    expect((await call('GET', '/api/me/avatar', { as: ben })).status).toBe(404);
  });

  it('judges the type from the bytes, not the header', async () => {
    expect((await put('/api/me/avatar', ava, image('gif'), 'image/webp')).status).toBe(415);
    const text = new TextEncoder().encode('<script>alert(1)</script>');
    expect((await put('/api/me/avatar', ava, text, 'image/png')).status).toBe(415);
    // A real WebP is accepted even when the header lies.
    expect((await put('/api/me/avatar', ava, image('webp'), 'text/plain')).status).toBe(200);
  });

  it('refuses an empty body and a body over 100 KB, but allows exactly 100 KB', async () => {
    expect((await put('/api/me/avatar', ava, new Uint8Array(0))).status).toBe(400);
    expect((await put('/api/me/avatar', ava, image('webp', 100 * 1024 + 1))).status).toBe(413);
    expect((await put('/api/me/avatar', ava, image('webp', 100 * 1024))).status).toBe(200);
  });

  it('refuses a cross-origin write and a signed-out caller', async () => {
    const cross = await call('PUT', '/api/me/avatar', {
      as: ava,
      bytes: { data: image('webp'), type: 'image/webp' },
      origin: 'https://evil.example',
    });
    expect(cross.status).toBe(403);
    expect((await put('/api/me/avatar', undefined, image('webp'))).status).toBe(401);
    expect((await call('GET', '/api/me/avatar')).status).toBe(401);
  });

  it('enforces the 100 KB limit while streaming when Content-Length is absent, invalid, or understated', async () => {
    const sendStream = async (
      chunkCount: number,
      chunkSize: number,
      extraHeaders: Record<string, string> = {},
    ) => {
      let emitted = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (emitted >= chunkCount) {
            controller.close();
            return;
          }
          const chunk = emitted === 0 ? image('webp', chunkSize) : new Uint8Array(chunkSize);
          emitted += 1;
          controller.enqueue(chunk);
        },
      });
      const ctx = createExecutionContext();
      const res = await app.fetch(
        new Request('http://localhost/api/me/avatar', {
          method: 'PUT',
          headers: {
            Cookie: ava.cookie,
            Origin: 'http://localhost',
            'Content-Type': 'image/webp',
            ...extraHeaders,
          },
          body,
        }),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return { res, emitted };
    };

    // Stream without Content-Length that would emit 20 x 16 KB = 320 KB; stops well before the end.
    const noHeader = await sendStream(20, 16 * 1024);
    expect(noHeader.res.status).toBe(413);
    expect(noHeader.emitted).toBeLessThan(20);

    // Invalid Content-Length header still enforces the streaming cap.
    const invalidHeader = await sendStream(10, 16 * 1024, { 'Content-Length': 'not-a-number' });
    expect(invalidHeader.res.status).toBe(413);

    // Understated Content-Length header still enforces the streaming cap.
    const lyingHeader = await sendStream(10, 16 * 1024, { 'Content-Length': '10' });
    expect(lyingHeader.res.status).toBe(413);
  });

  it('produces strictly distinct avatarVersion values on back-to-back uploads and preserves immutable caching on images', async () => {
    const first = await put('/api/me/avatar', ava, image('webp'));
    const second = await put('/api/me/avatar', ava, image('png'), 'image/png');
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    expect(first.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const v1 = ((await first.json()) as { avatarVersion: number }).avatarVersion;
    const v2 = ((await second.json()) as { avatarVersion: number }).avatarVersion;
    expect(v2).toBeGreaterThan(v1);

    const img = await call('GET', `/api/me/avatar?v=${v2}`, { as: ava });
    expect(img.status).toBe(200);
    expect(img.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');
    expect(img.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});

describe('/api/admin/people/:id/avatar', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('lets a parent set, read and remove a kid picture', async () => {
    const path = `/api/admin/people/${ava.id}/avatar`;
    const sent = image('webp');
    expect((await put(path, parent, sent)).status).toBe(200);

    const got = await call('GET', path, { as: parent });
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(sent);
    // The kid sees it as their own too.
    expect((await call('GET', '/api/me/avatar', { as: ava })).status).toBe(200);

    expect((await call('DELETE', path, { as: parent })).status).toBe(200);
    expect((await call('GET', path, { as: parent })).status).toBe(404);
  });

  it('shows avatarVersion in the people list and the home view', async () => {
    await put(`/api/admin/people/${ava.id}/avatar`, parent, image('webp'));

    const people = (await (await call('GET', '/api/admin/people', { as: parent })).json()) as {
      people: { id: number; avatarVersion: number | null }[];
    };
    expect(people.people.find((p) => p.id === ava.id)?.avatarVersion).toBeGreaterThan(0);
    expect(people.people.find((p) => p.id === ben.id)?.avatarVersion).toBeNull();

    const home = (await (await call('GET', '/api/admin/home', { as: parent })).json()) as {
      kids: { id: number; avatarVersion: number | null }[];
    };
    expect(home.kids.find((k) => k.id === ava.id)?.avatarVersion).toBeGreaterThan(0);
    expect(home.kids.find((k) => k.id === ben.id)?.avatarVersion).toBeNull();
  });

  it('keeps kids out', async () => {
    const path = `/api/admin/people/${ben.id}/avatar`;
    expect((await put(path, ava, image('webp'))).status).toBe(403);
    expect((await call('GET', path, { as: ava })).status).toBe(403);
    expect((await call('DELETE', path, { as: ava })).status).toBe(403);
  });

  it('answers 404 for a missing person and 400 for a bad id', async () => {
    expect((await put('/api/admin/people/999999/avatar', parent, image('webp'))).status).toBe(404);
    expect((await put('/api/admin/people/abc/avatar', parent, image('webp'))).status).toBe(400);
  });
});
