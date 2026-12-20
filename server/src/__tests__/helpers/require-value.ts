import assert from 'node:assert/strict';

/** Check fixture assumptions at runtime, preserving valid values such as false and zero. */
export function requireValue<T>(value: T): NonNullable<T> {
  assert(value != null, 'Expected a test fixture value, received null or undefined');
  return value;
}
