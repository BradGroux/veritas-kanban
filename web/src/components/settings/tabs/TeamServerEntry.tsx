import { useState } from 'react';
import { Button, Group, Stack, Text, TextInput } from '@mantine/core';

// No cross-origin requests, session forwarding or persistent server registry.
// Either server can use "local" as its store ID. Only the origin selects a server.
export function teamOrigin(value: string, current: URL) {
  if (!/^https:\/\/[^/?#\\\s@]+\/?$/i.test(value.trim())) return null;
  try {
    const target = new URL(value.trim());
    if (target.hostname.replace(/\.$/, '') === current.hostname.replace(/\.$/, '')) return null;
    return target.origin;
  } catch {
    return null;
  }
}

export function TeamServerEntry() {
  const [value, setValue] = useState('');
  const origin = teamOrigin(value, new URL(window.location.href));
  return (
    <Stack gap="var(--page-gap, 16px)" className="min-w-0 max-w-3xl">
      <div className="panel-heading">
        <Text fw={600}>Team server</Text>
        <Text size="sm" className="break-all">
          Current server · {window.location.origin}
        </Text>
        <Text size="sm" c="dimmed">
          Sign in to your team’s server in a new tab. Tasks and drafts stay on their original
          server.
        </Text>
      </div>
      <Group align="end" gap="sm" className="team-server-fields">
        <TextInput
          className="min-w-0 flex-1 basis-64"
          type="url"
          autoComplete="off"
          label="Team server address"
          placeholder="https://team.example.org"
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
          error={
            value.trim() && !origin
              ? 'Enter an HTTPS address on a different host, without a path or sign-in details.'
              : undefined
          }
        />
        {origin ? (
          <Button
            component="a"
            href={origin + '/'}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            Open team server ↗
          </Button>
        ) : (
          <Button disabled>Open team server ↗</Button>
        )}
      </Group>
      {origin && (
        <Text size="sm" role="status">
          Only sign in if you trust {origin}.
        </Text>
      )}
    </Stack>
  );
}
