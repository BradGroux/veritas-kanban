import { useState } from 'react';
import { Button, Group, Select, SimpleGrid, Text } from '@mantine/core';
import { defaults, usePersonal, type Personal } from '@/contexts/PersonalPreferences';
const fields = ['inherit', 'show', 'hide'];
const controls = [
  ['layout', 'Default board view', ['inherit', 'cards', 'compact', 'list']],
  ['density', 'Card spacing', ['standard', 'tight', 'roomy']],
  ['editor', 'Task description editor', ['inherit', 'markdown', 'plain']],
  ['duration', 'Notification time', ['5', '10', '20']],
  ['priority', 'Priority indicator', fields],
  ['project', 'Project badge', fields],
  ['sprint', 'Sprint badge', fields],
] as const;
export function PersonalSettings() {
  const { values, save } = usePersonal();
  const [changes, setChanges] = useState<Partial<Personal>>({});
  const [failed, setFailed] = useState(false);
  if (!save) return null;
  const draft = { ...values, ...changes };
  const dirty = Object.keys(changes).length > 0;
  function clear() {
    setChanges({});
    setFailed(false);
  }
  return (
    <>
      <Text size="sm">
        Only for you in this workspace on this device. A view chosen on the board takes precedence
        for that project. Shared defaults apply to everyone who follows them.
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {controls.map(([field, label, options]) => (
          <Select
            key={field}
            label={label}
            value={draft[field]}
            allowDeselect={false}
            data={options.map((value) => ({
              value,
              label:
                value === 'inherit'
                  ? 'Shared default'
                  : field === 'duration'
                    ? value + ' seconds'
                    : value[0].toUpperCase() + value.slice(1),
            }))}
            onChange={(value) => {
              if (value) setChanges({ ...changes, [field]: value });
            }}
          />
        ))}
      </SimpleGrid>
      {failed && (
        <Text role="alert" c="red">
          Could not save on this device. Allow local storage and retry.
        </Text>
      )}
      <Group>
        <Button
          disabled={!dirty}
          onClick={() => {
            if (save(changes)) clear();
            else setFailed(true);
          }}
        >
          {failed ? 'Retry save' : 'Save personal defaults'}
        </Button>
        <Button variant="default" disabled={!dirty} onClick={clear}>
          Cancel changes
        </Button>
        <Button variant="subtle" onClick={() => setChanges(defaults)}>
          Reset personal defaults
        </Button>
      </Group>
    </>
  );
}
