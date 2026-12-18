// Outgoing email, as an interface plus the real sender. Permanent.
//
// Why an interface: routes only need "send this email to this address". Hiding the real sender
// (Cloudflare's send_email binding) behind this type lets tests pass in a fake that records
// outgoing messages instead of sending real email.

export interface AndroidReleaseEmail {
  versionName: string;
  versionCode: number;
  assetName: string;
  downloadUrl: string;
  notesMarkdown: string;
  expiresInDays: number;
}

export interface Mailer {
  /** Emails a 6-digit sign-in code to a registered person. */
  sendLoginCode(email: string, code: string): Promise<void>;
  /** Emails a new Android APK download link and compiled release notes. */
  sendAndroidRelease(email: string, release: AndroidReleaseEmail): Promise<void>;
}

export interface EmailMailerOptions {
  /** Sender email address on a Cloudflare Email Routing domain (from `EMAIL_FROM` Worker var). */
  fromEmail?: string;
  /** Display name used in the From header and email copy (defaults to "Family Chores"). */
  appName?: string;
}

const DEFAULT_APP_NAME = 'Family Chores';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const CODE_STYLE = 'background:#f4f4f4;padding:1px 4px;border-radius:3px;font-size:0.9em';

// Formats inline code, bold and italic on already-HTML-escaped text without touching stashed HTML.
function formatInlineEmphasis(escaped: string, stash: (fragment: string) => string): string {
  // Stash inline code first so **bold** and _italic_ never format inside `code`.
  let html = escaped.replace(/`([^`]+)`/g, (_, code: string) =>
    stash(`<code style="${CODE_STYLE}">${code}</code>`),
  );
  // Bold: **text**
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Italic: _text_
  html = html.replace(/(^|[\s(])_([^_]+)_(?=$|[\s).,!?:;])/g, '$1<em>$2</em>');
  return html;
}

// Formats inline markdown tokens after HTML escaping. Only https:// links are turned into anchors.
// Code spans and links are stashed before bold/italic formatting so URLs (e.g. containing _, *,
// or `) and code spans are never corrupted by later emphasis regexes.
const PLACEHOLDER_DELIM = '\uE000';
const PLACEHOLDER_RE = /\uE000(\d+)\uE000/g;

function renderInlineMarkdown(raw: string): string {
  const escaped = escapeHtml(raw.replaceAll(PLACEHOLDER_DELIM, ''));
  const placeholders: string[] = [];
  const stash = (fragment: string): string => {
    const index = placeholders.length;
    placeholders.push(fragment);
    return `${PLACEHOLDER_DELIM}${index}${PLACEHOLDER_DELIM}`;
  };

  // Single left-to-right pass handles both `code` spans and [label](https://...) links so a link
  // inside backticks stays literal code while a link label like [`cf43e4c`](https://...) still
  // gets inline formatting without exposing the href URL to emphasis regexes.
  const withStashedTokens = escaped.replace(
    /`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g,
    (_, code: string | undefined, label: string | undefined, url: string | undefined) => {
      if (code !== undefined) {
        return stash(`<code style="${CODE_STYLE}">${code}</code>`);
      }
      const formattedLabel = formatInlineEmphasis(label ?? '', stash);
      return stash(`<a href="${url ?? ''}">${formattedLabel}</a>`);
    },
  );

  let html = formatInlineEmphasis(withStashedTokens, stash);
  // Restore placeholders iteratively because a stashed <a> may contain a stashed <code> label.
  while (html.includes(PLACEHOLDER_DELIM)) {
    html = html.replace(PLACEHOLDER_RE, (_, idx: string) => placeholders[Number(idx)] ?? '');
  }
  return html;
}

// Minimal, safe Markdown-to-HTML converter for compiled release notes.
function renderNotesHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    if (line.startsWith('### ')) {
      closeList();
      out.push(
        `<h4 style="margin:14px 0 6px;font-size:14px;color:#161616">${renderInlineMarkdown(line.slice(4))}</h4>`,
      );
    } else if (line.startsWith('## ')) {
      closeList();
      out.push(
        `<h3 style="margin:18px 0 8px;font-size:16px;color:#161616">${renderInlineMarkdown(line.slice(3))}</h3>`,
      );
    } else if (line.startsWith('- ')) {
      if (!inList) {
        out.push('<ul style="margin:6px 0 12px;padding-left:20px">');
        inList = true;
      }
      out.push(`<li style="margin:4px 0">${renderInlineMarkdown(line.slice(2))}</li>`);
    } else {
      closeList();
      out.push(`<p style="margin:8px 0">${renderInlineMarkdown(line)}</p>`);
    }
  }
  closeList();
  return out.join('\n');
}

/**
 * Real sender backed by the `EMAIL` send_email binding. Takes the binding as an argument so a
 * test can hand in a fake binding and check exactly what would be sent.
 * Errors are thrown on purpose: the route catches and logs them without telling the caller, so
 * a registered and an unregistered address look identical (ADR 0001).
 */
export function createEmailMailer(binding: SendEmail, options: EmailMailerOptions = {}): Mailer {
  const fromEmail = options.fromEmail?.trim() ?? '';
  const appName = options.appName?.trim() || DEFAULT_APP_NAME;
  const from = { email: fromEmail, name: appName };

  function requireFrom(): { email: string; name: string } {
    if (!from.email || !/^[^\s@]+@[^\s@]+$/.test(from.email)) {
      throw new Error('EMAIL_FROM is not configured');
    }
    return from;
  }

  return {
    async sendLoginCode(email, code) {
      await binding.send({
        to: email,
        from: requireFrom(),
        subject: `Your ${appName} code: ${code}`,
        // Plain text first: it is what shows in notification previews. The code is short-lived
        // (10 minutes) so we say so, and tell people to ignore the message if it was not them.
        text:
          `Your sign-in code is ${code}.\n\n` +
          'It works for 10 minutes. If you did not ask for it, you can ignore this email.',
        html:
          `<p>Your sign-in code is:</p><p style="font-size:24px;letter-spacing:4px">` +
          `<strong>${code}</strong></p>` +
          '<p>It works for 10 minutes. If you did not ask for it, you can ignore this email.</p>',
      });
    },

    async sendAndroidRelease(email, release) {
      const safeAppName = escapeHtml(appName);
      const safeVersion = escapeHtml(release.versionName);
      const safeAsset = escapeHtml(release.assetName);
      const safeUrl = escapeHtml(release.downloadUrl);
      const notesHtml = renderNotesHtml(release.notesMarkdown);

      await binding.send({
        to: email,
        from: requireFrom(),
        subject: `${appName} Android v${release.versionName} is ready to install`,
        text:
          `A new version of the ${appName} Android app (v${release.versionName}, build ${release.versionCode}) is ready.\n\n` +
          `Download ${release.assetName}:\n${release.downloadUrl}\n\n` +
          `Open the link on your Android phone, download the APK, and tap it to update the app. ` +
          `This download link works for ${release.expiresInDays} days.\n\n` +
          `---\n\n${release.notesMarkdown.trim()}\n`,
        html:
          `<div style="font-family:system-ui,-apple-system,sans-serif;color:#161616;line-height:1.5;max-width:600px">` +
          `<h2 style="margin:0 0 8px;font-size:20px">${safeAppName} Android v${safeVersion}</h2>` +
          `<p style="margin:0 0 16px">A new version of the Android app (v${safeVersion}, build ${release.versionCode}) is ready to install.</p>` +
          `<p style="margin:0 0 12px">` +
          `<a href="${safeUrl}" style="display:inline-block;background:#0f62fe;color:#ffffff;text-decoration:none;padding:12px 20px;font-weight:600">` +
          `Download ${safeAsset}</a></p>` +
          `<p style="margin:0 0 16px;font-size:13px;color:#525252">` +
          `Open this link on your Android phone, download the APK, and tap it to update the app. ` +
          `This download link works for ${release.expiresInDays} days.</p>` +
          `<hr style="border:none;border-top:1px solid #e0e0e0;margin:20px 0" />` +
          notesHtml +
          `</div>`,
      });
    },
  };
}
