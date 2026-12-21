import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from './api';
import { PENDING_SOS_KEY } from './auth.store';

export interface RequestItem {
  id: number; reference: string; categoryCode: string; categoryName: string;
  urgency: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'SUBMITTED' | 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  description: string; locationText: string | null; district: string; peopleCount: number;
  source: string; submittedAt: string; completedAt: string | null;
  disasterTitle: string | null; distanceKm: number | null;
  locationSource: 'GPS' | 'PIN' | 'DISTRICT';
  /** Only when the server decided this viewer may have the exact point. */
  location: { latitude: number; longitude: number; accuracyM: number | null } | null;
  victim: { id: number; fullName: string; phone: string } | null;
  volunteer: { id: number; fullName: string; phone: string; ratingAvg: number | null } | null;
  assignment: { id: number; status: string; progressPct: number; hoursLogged: number | null; completionNotes: string | null } | null;
  hasFeedback: boolean;
  /** For a volunteer: which of their skills help with this request. Null for anyone else. */
  skillMatch: string[] | null;
  permissions: { canCancel: boolean; canClaim: boolean; canUpdateStatus: boolean; canLeaveFeedback: boolean };
}

export interface TimelineEvent {
  id: number; fromStatus: string | null; toStatus: string;
  actorName: string | null; actorRole: string; reason: string | null; occurredAt: string;
}

/** The ALL pill: every status under the other filters, not only the one selected. */
export const sumCounts = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);

export type Scope = 'mine' | 'available' | 'assigned' | 'all';

const EMPTY_COUNTS = { SUBMITTED: 0, ASSIGNED: 0, IN_PROGRESS: 0, COMPLETED: 0, CANCELLED: 0 };

/**
 * The feature-store pattern: readonly signals out, methods in, all the async
 * mess kept inside. Copy this shape for any other list screen.
 */
@Injectable({ providedIn: 'root' })
export class RequestsStore {
  private api = inject(Api);

  readonly items = signal<RequestItem[]>([]);
  readonly total = signal(0);
  readonly counts = signal<Record<string, number>>({ ...EMPTY_COUNTS });
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly page = signal(1);
  readonly pageSize = signal(10);
  /** What the last list's distances were measured from, as the server reported it. */
  readonly origin = signal<'LIVE' | 'HOME' | 'DISTRICT' | null>(null);

  async load(scope: Scope, filters: Record<string, unknown> = {}): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const r = await firstValueFrom(this.api.get<any>('/requests', {
        scope, page: this.page(), pageSize: this.pageSize(), ...filters,
      }));
      this.items.set(r.items ?? []);
      this.total.set(r.total ?? 0);
      this.counts.set({ ...EMPTY_COUNTS, ...(r.counts ?? {}) });
      this.origin.set(r.origin?.kind ?? null);
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load requests.');
      this.items.set([]);
    } finally {
      this.loading.set(false);
    }
  }

  getOne(id: number | string) {
    return firstValueFrom(
      this.api.get<{ request: RequestItem; timeline: TimelineEvent[] }>(`/requests/${id}`),
    );
  }

  create(payload: Record<string, unknown>) {
    return firstValueFrom(this.api.post<{ id: number; reference: string; duplicate?: boolean }>('/requests', payload));
  }

  /** An SOS that could not reach the server, kept on the phone until it can. */
  readonly pendingSos = signal<{ body: Record<string, unknown>; at: string } | null>(
    JSON.parse(localStorage.getItem(PENDING_SOS_KEY) ?? 'null'));
  private sending = false;

  saveSos(body: Record<string, unknown>): void {
    const p = { body, at: new Date().toISOString() };
    localStorage.setItem(PENDING_SOS_KEY, JSON.stringify(p));
    this.pendingSos.set(p);
  }

  private dropSos(): void {
    localStorage.removeItem(PENDING_SOS_KEY);
    this.pendingSos.set(null);
  }

  /**
   * Send the saved SOS, if there is one. Null when there is nothing to send or
   * the server is still out of reach; the SOS then stays saved for the next try.
   */
  async sendSavedSos(): Promise<{ id: number; reference: string; duplicate?: boolean } | null> {
    const p = this.pendingSos();
    if (!p || this.sending) return null;
    // An hour on, the danger and the position may both have changed: better to ask again.
    if (Date.now() - Date.parse(p.at) > 60 * 60_000) { this.dropSos(); return null; }
    this.sending = true;
    try {
      const r = await this.create(p.body);
      this.dropSos();
      return r;
    } catch (e) {
      const status = (e as ApiError).status;
      if (status === 0 || status === 401) return null;   // offline, or signed out: keep it for later
      this.dropSos();   // refused on its merits: retrying would fail the same way forever
      throw e;
    } finally {
      this.sending = false;
    }
  }

  claim(id: number) {
    return firstValueFrom(this.api.post<{ assignmentId: number }>(`/requests/${id}/claim`));
  }

  cancel(id: number, reason?: string) {
    return firstValueFrom(this.api.post(`/requests/${id}/cancel`, { reason }));
  }

  updateAssignment(assignmentId: number, payload: Record<string, unknown>) {
    return firstValueFrom(this.api.patch<{ status: string }>(`/assignments/${assignmentId}`, payload));
  }

  feedback(requestId: number, payload: Record<string, unknown>) {
    return firstValueFrom(this.api.post(`/requests/${requestId}/feedback`, payload));
  }
}
