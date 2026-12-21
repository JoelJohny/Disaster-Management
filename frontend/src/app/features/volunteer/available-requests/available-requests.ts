import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api } from '../../../core/services/api';
import { RequestsStore } from '../../../core/services/requests.store';
import { ReferenceStore } from '../../../core/services/reference.store';
import { AuthStore } from '../../../core/services/auth.store';
import { ToastService } from '../../../core/services/toast';
import {
  LocationService, LocateError, accuracyText, type Fix,
} from '../../../core/services/geolocation';
import { StatePanel } from '../../../shared/state-panel';
import { URGENCY_CLASS, label, when, distance } from '../../../shared/ui';
import type { ApiError } from '../../../core/services/api';

const LIVE_KEY = 'drms.volunteer.live';
const LIVE_MAX_AGE = 30 * 60 * 1000;

@Component({
  selector: 'app-available-requests',
  imports: [StatePanel, RouterLink],
  templateUrl: './available-requests.html',
  styleUrl: './available-requests.scss',
})
export class AvailableRequests {
  readonly store = inject(RequestsStore);
  readonly ref = inject(ReferenceStore);
  readonly auth = inject(AuthStore);
  private toast = inject(ToastService);
  private router = inject(Router);
  private geo = inject(LocationService);
  private api = inject(Api);

  readonly sorts = [
    { key: 'match', label: 'Best match' },
    { key: 'urgency', label: 'Most urgent' },
    { key: 'distance', label: 'Nearest' },
    { key: 'newest', label: 'Newest' },
  ] as const;
  readonly sort = signal<'match' | 'urgency' | 'distance' | 'newest'>('urgency');
  readonly category = signal<string>('');
  readonly claiming = signal<number | null>(null);

  /** Only requests the volunteer's skills suit. */
  readonly matchOnly = signal(false);
  /** Only requests inside the volunteer's service radius. */
  readonly withinRadius = signal(false);
  readonly radiusKm = signal<number | null>(null);
  readonly mySkills = signal<string[]>([]);

  /**
   * A live position the volunteer shared, and when. Null means the server
   * measures from their saved base, or their district centre without one.
   *
   * It is sent with each query and never stored on the server — the server
   * has no need to know where a volunteer is, only how far each request is. It
   * is kept in this browser tab for LIVE_MAX_AGE, so moving between screens
   * does not lose it, and it is refreshed silently when the browser already
   * allows location.
   */
  readonly live = signal<(Fix & { at: number }) | null>(null);
  readonly locating = signal(false);
  readonly progress = signal<number | null>(null);

  readonly URGENCY_CLASS = URGENCY_CLASS;
  readonly distance = distance;
  readonly label = label;
  readonly when = when;
  readonly accuracyText = accuracyText;

  constructor() {
    this.ref.load();
    this.restoreLive();
    if (this.auth.isVolunteer()) {
      // A volunteer with skills sees the requests those skills suit first.
      this.sort.set('match');
      firstValueFrom(this.api.get<{ serviceRadiusKm: number; skills: string[] }>('/volunteer/profile'))
        .then(p => { this.radiusKm.set(p.serviceRadiusKm); this.mySkills.set(p.skills); })
        .catch(() => { /* filters that need the profile stay hidden */ });
    }
    this.load();
    // No prompt without a click: only refresh on arrival if permission is already given.
    this.geo.permission().then(state => {
      if (state === 'granted' && !this.live()) this.useMyLocation(true);
    });
  }

  private restoreLive(): void {
    try {
      const raw = sessionStorage.getItem(LIVE_KEY);
      const v = raw ? JSON.parse(raw) : null;
      if (v && Date.now() - v.at < LIVE_MAX_AGE) this.live.set(v);
    } catch { /* ignore */ }
  }

  /** "your base (Kalamassery)", "the centre of Ernakulam" — what the distances are from. */
  readonly originText = computed(() => {
    const kind = this.live() ? 'LIVE' : this.store.origin();
    const u = this.auth.user();
    if (kind === 'LIVE') return 'your current location';
    if (kind === 'HOME') return `your base${u?.homeLocation?.label ? ` (${u.homeLocation.label})` : ''}`;
    return `the centre of ${u?.district ?? 'your district'}`;
  });

  load(): void {
    const o = this.live();
    this.store.load('available', {
      sort: this.sort(),
      categoryCode: this.category() || undefined,
      page: 1, pageSize: 50,
      nearLat: o?.latitude,
      nearLng: o?.longitude,
      matchOnly: this.matchOnly() ? 'true' : undefined,
      withinKm: this.withinRadius() ? this.radiusKm() ?? undefined : undefined,
    });
  }

  toggleMatchOnly(): void { this.matchOnly.update(v => !v); this.load(); }
  toggleWithinRadius(): void { this.withinRadius.update(v => !v); this.load(); }

  /**
   * Measure from where the volunteer is now. A fix rougher than 2 km is not
   * used: a laptop guessing from the network can be further off than the
   * volunteer's saved base, and ranking the queue by it would be worse, not
   * better. `silent` is the automatic refresh on arrival, which says nothing
   * when it fails.
   */
  async useMyLocation(silent = false): Promise<void> {
    this.locating.set(true);
    this.progress.set(null);
    try {
      const f = await this.geo.best({ maxMs: 10000, goodEnoughM: 50, onProgress: p => this.progress.set(p.accuracyM) });
      if (f.accuracyM > 2000) {
        if (!silent) {
          this.toast.error('Position too rough to use',
            `Your device could only place you within ${accuracyText(f.accuracyM)}. Distances stay measured from ${this.originText()}.`);
        }
        return;
      }
      const v = { ...f, at: Date.now() };
      this.live.set(v);
      try { sessionStorage.setItem(LIVE_KEY, JSON.stringify(v)); } catch { /* ignore */ }
      if (!silent) this.sort.set('distance');
      this.load();
    } catch (e) {
      if (!silent) {
        const why = e instanceof LocateError ? e.message : 'Your position could not be found.';
        this.toast.error('Location unavailable', `${why} Distances stay measured from ${this.originText()}.`);
      }
    } finally {
      this.locating.set(false);
    }
  }

  liveAge(): string {
    const l = this.live();
    return l ? when(new Date(l.at).toISOString()) : '';
  }

  stopUsingLive(): void {
    this.live.set(null);
    try { sessionStorage.removeItem(LIVE_KEY); } catch { /* ignore */ }
    this.load();
  }

  setSort(s: 'match' | 'urgency' | 'distance' | 'newest'): void { this.sort.set(s); this.load(); }
  setCategory(c: string): void { this.category.set(c); this.load(); }

  /**
   * The atomic claim, from the client's side.
   *
   * Two volunteers pressing this within the same second is the case the whole
   * design exists for: exactly one gets 201, the other gets 409 naming the
   * winner. There is no optimistic update here — we wait for the server,
   * because guessing the outcome is precisely what must not happen.
   */
  async claim(id: number, reference: string): Promise<void> {
    if (this.claiming() !== null) return;
    this.claiming.set(id);
    try {
      await this.store.claim(id);
      this.toast.success('Request accepted', `${reference} is yours. Contact details are now visible.`);
      this.router.navigate(['/requests', id]);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'ALREADY_CLAIMED') {
        this.toast.error('Too late', err.message);
      } else {
        this.toast.error('Could not accept', err.message);
      }
      this.load();   // the card should disappear either way
    } finally {
      this.claiming.set(null);
    }
  }
}
