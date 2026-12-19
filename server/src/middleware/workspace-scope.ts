// Personal and shared servers each bind one store. An omitted selector uses
// that store. Never coerce a malformed or repeated selector into the default.
export const DEFAULT_WORKSPACE_ID = 'local';

export function matchesWorkspace(value: unknown): boolean {
  return value === undefined || value === DEFAULT_WORKSPACE_ID;
}
