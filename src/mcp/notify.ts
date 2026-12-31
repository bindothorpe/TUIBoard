export interface NotifyTarget {
  resourceUpdated(uri: string): void;
  resourcesChanged(): void;
}

/**
 * Coalesces resource update signals so rapid edits (typing, bulk tool calls)
 * produce at most one URI-only notification per resource per quiet window.
 */
export class ResourceNotifier {
  private readonly pendingUris = new Set<string>();
  private pendingListChanged = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly target: () => NotifyTarget | null,
    private readonly delayMs = 150,
  ) {}

  schedule(uris: Iterable<string>): void {
    let added = false;
    for (const uri of uris) {
      if (uri !== "") {
        this.pendingUris.add(uri);
        added = true;
      }
    }
    if (added) this.arm();
  }

  scheduleListChanged(): void {
    this.pendingListChanged = true;
    this.arm();
  }

  private arm(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delayMs);
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pendingUris.size === 0 && !this.pendingListChanged) return;
    const uris = [...this.pendingUris];
    const listChanged = this.pendingListChanged;
    this.pendingUris.clear();
    this.pendingListChanged = false;
    const target = this.target();
    if (!target) return;
    for (const uri of uris) target.resourceUpdated(uri);
    if (listChanged) target.resourcesChanged();
  }

  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pendingUris.clear();
    this.pendingListChanged = false;
  }
}
