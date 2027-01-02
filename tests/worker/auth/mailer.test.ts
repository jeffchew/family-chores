// Tests for the real mailer using a fake send_email binding. Permanent.
// Why: we cannot send real email in tests, but we can prove the message has the right sender,
// recipient, code/release link and HTML escaping, and that binding errors reach the caller.
import { describe, expect, it } from 'vitest';
import { createEmailMailer } from '../../../src/worker/services/mailer';

/** Fake binding that records what it was asked to send. */
function fakeBinding(fail = false) {
  const sent: unknown[] = [];
  const binding = {
    async send(message: unknown) {
      if (fail) throw new Error('E_RECIPIENT_PLAN_RESTRICTED');
      sent.push(message);
      return { messageId: 'x' };
    },
  } as unknown as SendEmail;
  return { binding, sent };
}

describe('createEmailMailer', () => {
  const mailerOpts = { fromEmail: 'noreply@example.com' };

  it('sends the code from the configured EMAIL_FROM address to the person', async () => {
    const { binding, sent } = fakeBinding();
    await createEmailMailer(binding, mailerOpts).sendLoginCode('kid@example.com', '123456');
    const m = sent[0] as {
      to: string;
      from: { email: string; name: string };
      subject: string;
      text: string;
    };
    expect(m.to).toBe('kid@example.com');
    expect(m.from.email).toBe('noreply@example.com');
    expect(m.from.name).toBe('Family Chores');
    expect(m.subject).toContain('123456');
    expect(m.text).toContain('123456');
  });

  it('supports a custom APP_NAME and rejects missing EMAIL_FROM', async () => {
    const { binding, sent } = fakeBinding();
    await createEmailMailer(binding, {
      fromEmail: 'hello@example.test',
      appName: 'Home Helper',
    }).sendLoginCode('kid@example.com', '654321');
    const m = sent[0] as { from: { email: string; name: string }; subject: string };
    expect(m.from).toEqual({ email: 'hello@example.test', name: 'Home Helper' });
    expect(m.subject).toBe('Your Home Helper code: 654321');

    await expect(
      createEmailMailer(binding).sendLoginCode('a@example.com', '111111'),
    ).rejects.toThrow('EMAIL_FROM is not configured');
  });

  it('lets binding errors through so the route can log them', async () => {
    const { binding } = fakeBinding(true);
    await expect(
      createEmailMailer(binding, mailerOpts).sendLoginCode('a@example.com', '111111'),
    ).rejects.toThrow('E_RECIPIENT_PLAN_RESTRICTED');
  });

  it('sends Android release notes and download link with escaped HTML', async () => {
    const { binding, sent } = fakeBinding();
    await createEmailMailer(binding, mailerOpts).sendAndroidRelease('kid@example.com', {
      versionName: '1.1',
      versionCode: 2,
      assetName: 'family-chores-v1.1.apk',
      downloadUrl: 'https://chores.example.com/api/android/download?asset=42&sig=abc',
      notesMarkdown:
        '## Android APK changes\n\n- **pwa:** add <script>alert(1)</script> push ([`cf43e4c`](https://github.com/example-family/family-chores/commit/cf43e4c))',
      expiresInDays: 30,
    });
    const m = sent[0] as {
      to: string;
      from: { email: string };
      subject: string;
      text: string;
      html: string;
    };
    expect(m.to).toBe('kid@example.com');
    expect(m.from.email).toBe('noreply@example.com');
    expect(m.subject).toBe('Family Chores Android v1.1 is ready to install');
    expect(m.text).toContain('https://chores.example.com/api/android/download?asset=42&sig=abc');
    expect(m.text).toContain('Android APK changes');
    expect(m.html).toContain('Download family-chores-v1.1.apk');
    expect(m.html).toContain('<strong>pwa:</strong>');
    expect(m.html).toContain(
      '<a href="https://github.com/example-family/family-chores/commit/cf43e4c"><code style="background:#f4f4f4;padding:1px 4px;border-radius:3px;font-size:0.9em">cf43e4c</code></a>',
    );
    expect(m.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(m.html).not.toContain('<script>');
  });

  it('does not corrupt URLs containing underscores, asterisks, or backticks in release notes', async () => {
    const { binding, sent } = fakeBinding();
    await createEmailMailer(binding, mailerOpts).sendAndroidRelease('kid@example.com', {
      versionName: '1.2',
      versionCode: 3,
      assetName: 'family-chores-v1.2.apk',
      downloadUrl: 'https://chores.example.com/api/android/download?asset=43&sig=xyz',
      notesMarkdown: [
        '- See [release _notes_](https://example.com/a_b_c/**star**/`tick`?x=_1_) and _real italic_',
        '- Literal code `**not bold** _not italic_ [not link](https://example.com)`',
      ].join('\n'),
      expiresInDays: 30,
    });
    const m = sent[0] as { html: string };
    expect(m.html).toContain(
      '<a href="https://example.com/a_b_c/**star**/`tick`?x=_1_">release <em>notes</em></a>',
    );
    expect(m.html).toContain('and <em>real italic</em>');
    expect(m.html).toContain(
      '<code style="background:#f4f4f4;padding:1px 4px;border-radius:3px;font-size:0.9em">**not bold** _not italic_ [not link](https://example.com)</code>',
    );
  });
});
