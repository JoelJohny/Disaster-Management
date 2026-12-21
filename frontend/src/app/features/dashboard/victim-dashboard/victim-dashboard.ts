import { Component, HostListener, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { AuthStore } from '../../../core/services/auth.store';
import { RequestsStore, type RequestItem } from '../../../core/services/requests.store';
import { ToastService } from '../../../core/services/toast';
import { ReferenceStore } from '../../../core/services/reference.store';
import { LocationService, accuracyText, type Fix } from '../../../core/services/geolocation';
import { StatePanel } from '../../../shared/state-panel';
import { ConfirmDialog } from '../../../shared/confirm-dialog';
import { STATUS_CLASS, label, when } from '../../../shared/ui';

interface VictimDash {
  openRequests: number;
  totalRequests: number;
  activeDisaster: {
    title: string; severity: string; state: string; district: string;
    helplineNumber: string | null; startDate: string;
  } | null;
  /** What the camp distance is measured from: the saved home, or the district centre. */
  originKind: 'HOME' | 'DISTRICT';
  nearestCamp: {
    id: number; name: string; address: string; district: string;
    capacity: number; currentOccupancy: number; status: string;
    contactPhone: string | null; distanceKm: number;
  } | null;
}

@Component({
  selector: 'app-victim-dashboard',
  imports: [RouterLink, StatePanel, ConfirmDialog],
  templateUrl: './victim-dashboard.html',
  styleUrl: './victim-dashboard.scss',
})
export class VictimDashboard {
  private api = inject(Api);
  private store = inject(RequestsStore);
  private toast = inject(ToastService);
  private router = inject(Router);
  private geo = inject(LocationService);
  readonly auth = inject(AuthStore);

  readonly data = signal<VictimDash | null>(null);
  readonly recent = signal<RequestItem[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly sosOpen = signal(false);
  readonly sosBusy = signal(false);

  readonly STATUS_CLASS = STATUS_CLASS;
  readonly label = label;
  readonly when = when;
  readonly accuracyText = accuracyText;

  private ref = inject(ReferenceStore);
  /** An SOS that could not reach the server, waiting on this phone. */
  readonly saved = this.store.pendingSos;
  /** The server is out of reach: the browser says so, or a request just failed to get there. */
  readonly offline = signal(!navigator.onLine);
  /** The phone's position for the SOS text, improving while the offline card is up. */
  readonly fix = signal<Fix | null>(null);
  readonly locating = signal(false);
  /** As the SOS button: a fix wider than 2 km is worse than the saved home. */
  readonly goodFix = computed(() => {
    const f = this.fix();
    return f && f.accuracyM <= 2000 ? f : null;
  });

  /**
   * The SOS as a text, ready in the phone's own messaging app. A link rather
   * than a script, because a browser opens another app only from a tap.
   * Five decimals is about a metre, and plain ASCII keeps it to one text.
   */
  readonly smsHref = computed(() => {
    const to = this.ref.sosSmsNumber();
    if (!to) return null;
    const f = this.goodFix();
    const body = f ? `SOS ${f.latitude.toFixed(5)},${f.longitude.toFixed(5)} ${f.accuracyM}m ` : 'SOS ';
    // iPhones take the body after & rather than the standard ?.
    const sep = /iPhone|iPad/.test(navigator.userAgent) ? '&' : '?';
    return `sms:${to.replace(/[^\d+]/g, '')}${sep}body=${encodeURIComponent(body)}`;
  });

  constructor() {
    this.load();
    effect(() => { if (this.offline()) untracked(() => this.locate()); });
  }

  @HostListener('window:offline') wentOffline(): void { this.offline.set(true); }
  @HostListener('window:online') cameBack(): void { this.offline.set(false); this.load(); }

  /** Satellites need no data, but a phone's first fix after a while can take a minute. */
  private async locate(): Promise<void> {
    if (this.locating()) return;
    this.locating.set(true);
    try {
      await this.geo.best({ maxMs: 60_000, goodEnoughM: 30, onProgress: f => this.fix.set(f) });
    } catch {
      /* no fix: the text goes without one, and the server uses the saved home or district */
    } finally {
      this.locating.set(false);
    }
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [dash, list] = await Promise.all([
        firstValueFrom(this.api.get<VictimDash>('/dashboard/victim')),
        firstValueFrom(this.api.get<any>('/requests', { scope: 'mine', pageSize: 3 })),
      ]);
      this.data.set(dash);
      this.recent.set(list.items ?? []);
      this.offline.set(false);
    } catch (e) {
      if ((e as ApiError).status === 0) this.offline.set(true);
      this.error.set((e as ApiError).message ?? 'Could not load your dashboard.');
    } finally {
      this.loading.set(false);
    }
  }

  campFullness(): number {
    const c = this.data()?.nearestCamp;
    return c ? Math.round((c.currentOccupancy / c.capacity) * 100) : 0;
  }

  /** What the SOS dialog is doing while it waits for a position. */
  readonly sosStatus = signal('');

  /**
   * One tap, no form. Files a CRITICAL rescue request at the best position that
   * can be had, in this order:
   *
   *   1. the device, refined for up to 8 seconds — if it is within 2 km, which
   *      is close enough for a rescue team to start from;
   *   2. the home location the victim saved on their profile, as a pin;
   *   3. the centre of their registered district, marked approximate.
   *
   * The position is a bonus, never a gate: an SOS must go out whether or not
   * the phone can see a satellite, so every failure falls through to the next.
   * The server falls back to the account's own phone number, which is why this
   * can post without a contact field.
   */
  async sendSos(): Promise<void> {
    this.sosBusy.set(true);
    const user = this.auth.user()!;
    const home = user.homeLocation ?? null;

    type Point = { latitude: number; longitude: number; locationSource: 'GPS' | 'PIN'; accuracyM?: number;
                   district: string; how: string };
    let point: Point | null = null;

    this.sosStatus.set('Finding your position…');
    try {
      const f = await this.geo.best({
        maxMs: 8000, goodEnoughM: 50,
        onProgress: p => this.sosStatus.set(`Finding your position… ${accuracyText(p.accuracyM)} so far`),
      });
      if (f.accuracyM <= 2000) {
        const place = await this.geo.reverse(f.latitude, f.longitude).catch(() => null);
        if (!place || place.inServiceArea) {
          point = { latitude: f.latitude, longitude: f.longitude, locationSource: 'GPS', accuracyM: f.accuracyM,
                    district: place?.district ?? user.district, how: `at your current location (${accuracyText(f.accuracyM)})` };
        }
      }
    } catch { /* no fix — fall through */ }
    if (!point && home) {
      point = { latitude: home.latitude, longitude: home.longitude, locationSource: 'PIN',
                district: user.district, how: `at your saved home${home.label ? ` (${home.label})` : ''}` };
    }
    this.sosStatus.set('Sending…');

    const base = {
      categoryCode: 'RESCUE',
      urgency: 'CRITICAL',
      source: 'SOS',
      peopleCount: 1,
      description: 'Emergency SOS raised from the victim dashboard. No further detail was given.',
    };
    const withPoint = point && {
      ...base,
      district: point.district,
      locationText: point.locationSource === 'GPS'
        ? 'SOS raised from dashboard — device location'
        : `SOS raised from dashboard — saved home${home?.label ? `, ${home.label}` : ''}`,
      latitude: point.latitude, longitude: point.longitude, locationSource: point.locationSource,
      ...(point.accuracyM != null ? { accuracyM: point.accuracyM } : {}),
    };
    const withoutPoint = {
      ...base,
      district: user.district,
      locationText: 'SOS raised from dashboard — registered district',
    };

    let body: Record<string, unknown> = withPoint ?? withoutPoint;
    try {
      let r: { id: number; reference: string; duplicate?: boolean };
      try {
        r = await this.store.create(body);
      } catch (e) {
        // A refused position must not cost the SOS: retry once on the district.
        if (!withPoint || !(e as ApiError).fieldErrors) throw e;
        point = null;
        r = await this.store.create(body = withoutPoint);
      }
      this.sosOpen.set(false);
      if (r.duplicate) {
        this.toast.error('SOS already sent', `${r.reference} is already with us, and volunteers near you have been alerted.`);
      } else {
        this.toast.error('SOS sent', `${r.reference} was filed as a critical rescue request ` +
          (point ? `${point.how}.` : `at the centre of ${user.district}. Keep your phone on: ` +
            `the volunteer who accepts it will call you to find out exactly where you are.`));
      }
      this.router.navigate(['/requests', r.id]);
    } catch (e) {
      if ((e as ApiError).status === 0) {
        // Kept on the phone and sent when the connection returns; the offline card offers a text meanwhile.
        this.store.saveSos(body);
        this.sosOpen.set(false);
        this.offline.set(true);
        this.toast.error('No connection: SOS saved',
          'It will be sent as soon as the connection returns. Send it by text now as well.');
      } else {
        this.toast.error('Could not send SOS', (e as ApiError).message);
      }
    } finally {
      this.sosBusy.set(false);
      this.sosStatus.set('');
    }
  }
}
