import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { ToastService } from '../../../core/services/toast';
import { StatePanel } from '../../../shared/state-panel';
import { dateTime, label, saveBlob } from '../../../shared/ui';

interface AuditEntry {
  id: number; action: string; entityType: string; entityId: number | null;
  piiRevealed: boolean; detail: string | null; ipAddress: string | null; occurredAt: string;
  actorName: string | null; actorEmail: string | null; actorRole: string | null;
}

const GROUPS = [
  ['', 'All actions'], ['auth', 'Sign-ins'], ['user', 'Accounts'], ['volunteer', 'Volunteers'],
  ['request', 'Requests'], ['assignment', 'Assignments'], ['feedback', 'Feedback'],
  ['disaster', 'Disaster events'], ['camp', 'Camps'], ['inventory', 'Stock'], ['item', 'Item catalogue'],
  ['donation', 'Donations'],
] as const;

/**
 * Who did what, when, and from where — every security-significant action in
 * the system, newest first. The table cannot be edited from here or anywhere
 * else: the application's database account may insert audit rows but never
 * change or delete one.
 */
@Component({
  selector: 'app-audit-log',
  imports: [FormsModule, StatePanel],
  templateUrl: './audit-log.html',
})
export class AuditLog {
  private api = inject(Api);
  private toast = inject(ToastService);

  readonly groups = GROUPS;
  group = '';
  piiOnly = false;
  search = '';
  from = '';
  to = '';

  readonly items = signal<AuditEntry[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly pageSize = 25;
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly downloading = signal(false);
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  readonly label = label;
  readonly dateTime = dateTime;

  constructor() { this.load(); }

  private filters(): Record<string, unknown> {
    return {
      group: this.group || undefined,
      piiOnly: this.piiOnly ? 'true' : undefined,
      q: this.search.trim() || undefined,
      from: this.from || undefined,
      to: this.to || undefined,
    };
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const r = await firstValueFrom(this.api.get<{ items: AuditEntry[]; total: number }>('/audit-logs',
        { ...this.filters(), page: this.page(), pageSize: this.pageSize }));
      this.items.set(r.items);
      this.total.set(r.total);
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load the audit log.');
    } finally {
      this.loading.set(false);
    }
  }

  refilter(): void { this.page.set(1); this.load(); }

  onSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.refilter(), 350);
  }

  get totalPages(): number { return Math.max(1, Math.ceil(this.total() / this.pageSize)); }

  goPage(p: number): void {
    if (p < 1 || p > this.totalPages) return;
    this.page.set(p);
    this.load();
  }

  /** "request.claim" -> "Request · claim". */
  actionLabel(a: string): string {
    const [group, verb] = a.split('.');
    return `${label(group)} · ${(verb ?? '').replace(/_/g, ' ')}`;
  }

  async exportCsv(): Promise<void> {
    this.downloading.set(true);
    try {
      saveBlob(await firstValueFrom(this.api.getBlob('/audit-logs', { ...this.filters(), format: 'csv' })),
        'audit-log.csv');
      this.toast.success('Downloaded', 'audit-log.csv');
    } catch (e) {
      this.toast.error('Could not download', (e as ApiError).message);
    } finally {
      this.downloading.set(false);
    }
  }
}
