// Objects are compared by field. Lists such as pinned apps are a single preference.
export interface PreferenceChange {
  path: string[];
  value?: unknown;
  remove?: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function preferenceChanges(before: unknown, after: unknown, path: string[] = []): PreferenceChange[] {
  if (Object.is(before, after)) return [];
  if (record(before) && record(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) =>
      preferenceChanges(before[key], after[key], [...path, key]));
  }
  if (Array.isArray(before) && Array.isArray(after) && JSON.stringify(before) === JSON.stringify(after)) return [];
  return after === undefined ? [{ path, remove: true }] : [{ path, value: structuredClone(after) }];
}

export function overlayPreferences<T extends object>(snapshot: T, changes: PreferenceChange[]): T {
  const result = structuredClone(snapshot);
  for (const { path, value } of changes) {
    let parent = result as Record<string, unknown>;
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(parent, key) || !record(parent[key])) {
        Object.defineProperty(parent, key, { value: {}, writable: true, enumerable: true, configurable: true });
      }
      parent = parent[key] as Record<string, unknown>;
    }
    const key = path[path.length - 1];
    if (value === undefined) delete parent[key];
    else Object.defineProperty(parent, key, { value: structuredClone(value), writable: true, enumerable: true, configurable: true });
  }
  return result;
}

// Each webview keeps its unsaved edits over incoming snapshots until Rust acknowledges them.
export class PreferenceWriter<T extends object> {
  private baseline: T;
  private snapshot: T;
  private pending: PreferenceChange[] = [];
  private saving: Promise<void> | null = null;

  private readonly writeChanges: (changes: PreferenceChange[]) => Promise<unknown>;
  private readonly report: (error: unknown, snapshot: T) => void;

  constructor(initial: T, writeChanges: (changes: PreferenceChange[]) => Promise<unknown>,
    report: (error: unknown, snapshot: T) => void) {
    this.writeChanges = writeChanges;
    this.report = report;
    this.snapshot = structuredClone(initial);
    this.baseline = this.snapshot;
  }

  receive(snapshot: T): T {
    this.snapshot = snapshot;
    const merged = overlayPreferences(snapshot, this.pending);
    this.baseline = structuredClone(merged);
    return merged;
  }

  save(next: T): Promise<void> {
    this.pending.push(...preferenceChanges(this.baseline, next));
    this.baseline = structuredClone(next);
    if (!this.saving && this.pending.length) this.saving = this.drain();
    return this.saving ?? Promise.resolve();
  }

  private async drain() {
    while (this.pending.length) {
      const batch = this.pending.slice();
      try {
        await this.writeChanges(batch);
      } catch (error) {
        this.pending.splice(0, batch.length);
        // Rust may have sent its snapshot before the write rejected.
        this.report(error, this.snapshot);
        continue;
      }
      this.pending.splice(0, batch.length);
    }
    this.saving = null;
  }
}
