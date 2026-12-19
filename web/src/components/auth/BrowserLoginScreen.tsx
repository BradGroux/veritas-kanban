import { useState, type FormEvent } from 'react';
import { Button, PasswordInput, Stack, TextInput } from '@mantine/core';
import { Lock } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { API_BASE } from '@/lib/config';

export function BrowserLoginScreen() {
  const { loginBrowser, status, sessionEnded } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = status?.remoteBrowserDisabled === true;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    const result = await loginBrowser(username, password);
    setPassword('');
    setIsSubmitting(false);
    if (!result.success) setError(result.error ?? 'Unable to sign in.');
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm space-y-8">
        <div className="space-y-2 text-center">
          <div className="mb-4 inline-flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Lock className="h-8 w-8" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold">
            {disabled ? 'Browser password sign-in unavailable' : 'Sign in to your workspace'}
          </h1>
          <p className="text-muted-foreground" role={sessionEnded ? 'status' : undefined}>
            {disabled
              ? 'Remote password sign-in is off. Open your personal board locally on its computer, or ask your operator for the team HTTPS address and available sign-in options.'
              : sessionEnded
                ? 'Your session ended. Sign in again to continue.'
                : 'Use the account provided by your workspace operator.'}
          </p>
        </div>

        {disabled ? (
          status?.openaiSignInEnabled && (
            <Button
              component="a"
              href={`${API_BASE}/auth/openai/start`}
              variant="outline"
              color="gray"
              fullWidth
              size="md"
            >
              Continue with ChatGPT
            </Button>
          )
        ) : (
          <Stack component="form" onSubmit={submit} gap="md">
            <TextInput
              name="username"
              label="Username"
              value={username}
              onChange={(event) => {
                setUsername(event.currentTarget.value);
                setError(null);
              }}
              autoComplete="username"
              autoFocus
              required
              size="md"
            />
            <PasswordInput
              name="password"
              label="Password"
              value={password}
              onChange={(event) => {
                setPassword(event.currentTarget.value);
                setError(null);
              }}
              autoComplete="current-password"
              required
              size="md"
              error={error}
              errorProps={{ role: 'alert' }}
            />
            <Button
              type="submit"
              size="md"
              disabled={!username.trim() || !password}
              loading={isSubmitting}
              fullWidth
            >
              Sign in
            </Button>
          </Stack>
        )}
      </div>
    </main>
  );
}
