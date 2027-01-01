// Only flat, explicitly named fields can become task data. Never evaluate a template.
const name = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value) &&
  !Object.hasOwn(Object.prototype, value);
export function validSource(source, fields) {
  return (
    !!source &&
    name(source.type) &&
    source.map &&
    typeof source.map === 'object' &&
    !Array.isArray(source.map) &&
    Object.keys(source).length === 2 &&
    Object.hasOwn(source, 'type') &&
    Object.hasOwn(source, 'map') &&
    fields.length === Object.keys(source.map).length &&
    new Set(Object.values(source.map)).size === fields.length &&
    fields.every((key) => Object.hasOwn(source.map, key) && name(source.map[key]))
  );
}
export function mapEvent(source, fields, values, executor) {
  const errors = [],
    mapped = Object.create(null);
  if (!validSource(source, fields))
    return {
      errors: ['Use a different field name for each input. Start each name with a letter.'],
    };
  if (!values || typeof values !== 'object' || Array.isArray(values))
    return { errors: ['Send an object of named fields.'] };
  for (const field of Object.keys(values))
    if (!Object.values(source.map).includes(field))
      errors.push('Unexpected field: ' + field.slice(0, 64));
  for (const key of fields) {
    const field = source.map[key];
    if (!Object.hasOwn(values, field)) errors.push('Missing field: ' + field);
    else {
      const v = values[field];
      if (
        typeof v !== 'string' ||
        (key === 'title' && (!v.trim() || v.trim().length > 500)) ||
        (key === 'desc' && v.length > 12000) ||
        (key === 'executor' && (!executor || v !== executor)) ||
        (['task', 'revision'].includes(key) &&
          (!/^(0|[1-9][0-9]*)$/.test(v) ||
            !Number.isSafeInteger(Number(v)) ||
            (key === 'task' && v === '0')))
      )
        errors.push('Invalid ' + key + ' in ' + field + '.');
      else mapped[key] = key === 'title' ? v.trim() : v;
    }
  }
  return { errors, mapped };
}
