// Sign-in screen. Permanent. Shown when GET /api/me says nobody is signed in.
// Why it exists: normal installs use two-step email-code sign-in (ADR 0001). When the Worker runs
// with DEMO_MODE = "true" (ADR 0037), GET /api/auth/mode tells this screen to replace the email
// form with one-click persona cards (and an optional access code field if DEMO_ACCESS_CODE is set).
// Run by: App.tsx, which passes onSignedIn so it can switch to the signed-in shell.

import { useEffect, useState, type FormEvent } from 'react';
import {
  Button,
  Form,
  InlineLoading,
  InlineNotification,
  Stack,
  Tag,
  TextInput,
} from '@carbon/react';
import {
  api,
  ApiError,
  getAuthMode,
  isOutage,
  type AuthModeResponse,
  type DemoPersonaKey,
  type Me,
} from '../api';
import { Card } from '../components/Card';

// Which step is showing in email-OTP mode.
type Step = 'email' | 'code';

const EMAIL_ONLY_MODE: AuthModeResponse = {
  demoMode: false,
  requiresCode: false,
  personas: [],
};

/** Turns an API error into a short message. Copy avoids revealing whether an email is registered. */
function messageFor(err: unknown, step: Step | 'demo'): string {
  if (err instanceof ApiError && err.status === 429) {
    return 'Too many tries. Wait a few minutes and try again.';
  }
  if (!navigator.onLine || isOutage(err)) {
    if (err instanceof ApiError && err.code === 'demo_unavailable') {
      return 'Demo data is resetting. Try again in a moment.';
    }
    return 'You need a connection to sign in. Check your signal and try again.';
  }
  if (step === 'email' && err instanceof ApiError && err.status === 400) {
    return 'Enter a valid email address.';
  }
  if (step === 'code' && err instanceof ApiError && err.status === 401) {
    return "That code didn't work. Try again.";
  }
  if (step === 'demo' && err instanceof ApiError && err.status === 401) {
    return "That access code didn't work. Try again.";
  }
  return 'Something went wrong. Try again.';
}

/** Two-step email-code sign-in form, or one-click persona cards in demo mode (ADR 0037). */
export function SignIn({
  onSignedIn,
  onBeforeDemoSignIn,
}: {
  onSignedIn: (me: Me) => void;
  onBeforeDemoSignIn?: () => Promise<void>;
}) {
  const [authMode, setAuthMode] = useState<AuthModeResponse | null>(null);
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [demoCode, setDemoCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [signingInPersona, setSigningInPersona] = useState<DemoPersonaKey | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAuthMode()
      .then((mode) => {
        if (!cancelled) setAuthMode(mode);
      })
      .catch(() => {
        // Default safely to normal email sign-in if /api/auth/mode is unreachable.
        if (!cancelled) setAuthMode(EMAIL_ONLY_MODE);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  // Demo mode: sign straight into one of the three fixed synthetic personas.
  async function signInDemo(persona: DemoPersonaKey) {
    if (busy) return;
    setBusy(true);
    setSigningInPersona(persona);
    setError(null);
    try {
      const payload = authMode?.requiresCode ? { persona, code: demoCode } : { persona };
      await api('POST', '/api/auth/demo', payload);
      await onBeforeDemoSignIn?.();
      onSignedIn(await api<Me>('GET', '/api/me'));
    } catch (err) {
      setError(messageFor(err, 'demo'));
      setBusy(false);
      setSigningInPersona(null);
    }
  }

  if (authMode === null) {
    return (
      <main className="app-shell app-narrow">
        <h1>Family Chores</h1>
        <InlineLoading description="Loading" />
      </main>
    );
  }

  if (authMode.demoMode) {
    const codeMissing = authMode.requiresCode && demoCode.trim() === '';
    return (
      <main className="app-shell app-narrow demo-signin">
        <Stack gap={5}>
          <div>
            <h1>Family Chores</h1>
            <p className="demo-signin-subtitle">
              Try the live demo with sample household data. Everything resets daily.
            </p>
          </div>
          {authMode.requiresCode && (
            <TextInput
              id="demo-access-code"
              labelText="Demo access code"
              type="password"
              autoComplete="off"
              value={demoCode}
              onChange={(e) => setDemoCode(e.target.value)}
              required
            />
          )}
          {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
          <Stack gap={5}>
            {authMode.personas.map((persona) => {
              const isSigningThis = signingInPersona === persona.key;
              return (
                <Card key={persona.key} className="demo-persona-card">
                  <Card.Header>
                    <Card.Title description={persona.description}>{persona.displayName}</Card.Title>
                  </Card.Header>
                  <Card.Body>
                    <div className="card-meta">
                      <Tag size="sm" type={persona.role === 'parent' ? 'blue' : 'teal'}>
                        {persona.role === 'parent' ? 'Parent' : 'Kid'}
                      </Tag>
                    </div>
                  </Card.Body>
                  <Card.Footer>
                    {isSigningThis ? (
                      <InlineLoading description={`Signing in as ${persona.displayName}`} />
                    ) : (
                      <Button
                        kind="primary"
                        size="md"
                        disabled={busy || codeMissing}
                        onClick={() => void signInDemo(persona.key)}
                      >
                        Sign in as {persona.displayName}
                      </Button>
                    )}
                  </Card.Footer>
                </Card>
              );
            })}
          </Stack>
        </Stack>
      </main>
    );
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
