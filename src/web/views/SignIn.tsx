// Sign-in screen. Permanent. Shown when GET /api/me says nobody is signed in.
// Why it exists: sign-in is email-code only (ADR 0001), so this is two steps: ask for an
// email, then ask for the 6-digit code that was sent to it.
// Run by: App.tsx, which passes onSignedIn so it can switch to the signed-in shell.

import { useState, type FormEvent } from 'react';
import { Button, Form, InlineLoading, InlineNotification, Stack, TextInput } from '@carbon/react';
import { api, ApiError, isOutage, type Me } from '../api';

// Which step is showing.
type Step = 'email' | 'code';

/** Turns an API error into a short message. Copy avoids revealing whether an email is registered. */
function messageFor(err: unknown, step: Step): string {
  if (err instanceof ApiError && err.status === 429) {
    return 'Too many tries. Wait a few minutes and try again.';
  }
  if (!navigator.onLine || isOutage(err)) {
    return 'You need a connection to sign in. Check your signal and try again.';
  }
  if (step === 'email' && err instanceof ApiError && err.status === 400) {
    return 'Enter a valid email address.';
  }
  if (step === 'code' && err instanceof ApiError && err.status === 401) {
    return "That code didn't work. Try again.";
  }
  return 'Something went wrong. Try again.';
}

/** Two-step email-code sign-in form. */
export function SignIn({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: ask the Worker to email a code. The answer is the same for unknown addresses.
  async function requestCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/api/auth/request', { email });
      setStep('code');
    } catch (err) {
      setError(messageFor(err, 'email'));
    } finally {
      setBusy(false);
    }
  }

  // Step 2: trade the code for a session cookie, then load who we are from /api/me so the
  // shell has the id as well as the name and role.
  async function verifyCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/api/auth/verify', { email, code });
      onSignedIn(await api<Me>('GET', '/api/me'));
    } catch (err) {
      setError(messageFor(err, 'code'));
      setBusy(false);
    }
  }

  return (
    <main className="app-shell app-narrow">
      <h1>Family Chores</h1>
      {step === 'email' ? (
        <Form onSubmit={requestCode}>
          <Stack gap={5}>
            <TextInput
              id="email"
              labelText="Email address"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
            {busy ? (
              <InlineLoading description="Sending code" />
            ) : (
              <Button kind="primary" size="md" type="submit">
                Send code
              </Button>
            )}
          </Stack>
        </Form>
      ) : (
        <Form onSubmit={verifyCode}>
          <Stack gap={5}>
            <InlineNotification
              kind="info"
              lowContrast
              hideCloseButton
              title="Check your email"
              subtitle="If that address is registered, we sent a 6-digit code."
            />
            <TextInput
              id="code"
              labelText="6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              required
            />
            {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
            {busy ? (
              <InlineLoading description="Signing in" />
            ) : (
              <Stack gap={3}>
                <Button kind="primary" size="md" type="submit" disabled={code.length !== 6}>
                  Sign in
                </Button>
                <Button
                  kind="ghost"
                  size="md"
                  onClick={() => {
                    setStep('email');
                    setCode('');
                    setError(null);
                  }}
                >
                  Use a different email
                </Button>
              </Stack>
            )}
          </Stack>
        </Form>
      )}
    </main>
  );
}
