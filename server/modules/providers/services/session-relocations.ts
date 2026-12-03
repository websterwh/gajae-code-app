// A transcript temporarily disappears from its old path during an SDK move.
// List/scan cleanup must not interpret that interval as a deleted conversation.
const relocating = new Set<string>();
export const isSessionRelocating = (id: string): boolean => relocating.has(id);
export function beginSessionRelocation(id: string): (() => void) | null {
  if (relocating.has(id)) return null;
  relocating.add(id);
  return () => { relocating.delete(id); };
}
