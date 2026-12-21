import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Api } from './api';

export interface Notification {
  id: number; type: string; title: string; body: string;
  targetUrl: string | null; readAt: string | null; createdAt: string;
}

/**
 * Polling, not WebSockets.
 *
 * Correctness here comes from a database constraint, not from a socket, so a
 * 15-second poll is sufficient and costs a fraction of the complexity. The
 * upgrade path to server-sent events is one day of work and no data change.
 */
@Injectable({ providedIn: 'root' })
export class NotificationStore {
  private api = inject(Api);

  readonly items = signal<Notification[]>([]);
  readonly unread = signal(0);
  readonly hasUnread = computed(() => this.unread() > 0);

  private timer: ReturnType<typeof setInterval> | null = null;

  async refresh(): Promise<void> {
    try {
      const r = await firstValueFrom(this.api.get<any>('/notifications'));
      this.items.set(r.items ?? []);
      this.unread.set(r.unread ?? 0);
    } catch { /* a failed poll is not worth surfacing */ }
  }

  private readonly onVisibility = () => { if (!document.hidden) this.refresh(); };

  /** Every `ms` while the tab is visible. A hidden tab asks nothing, and catches up the moment it is shown. */
  startPolling(ms = 15_000): void {
    this.stopPolling();
    this.refresh();
    this.timer = setInterval(() => { if (!document.hidden) this.refresh(); }, ms);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  stopPolling(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  async markAllRead(): Promise<void> {
    await firstValueFrom(this.api.post('/notifications/read'));
    this.unread.set(0);
    this.items.update(l => l.map(n => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
  }
}
