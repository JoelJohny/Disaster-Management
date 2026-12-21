import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from '../../../core/services/api';
import { AuthStore } from '../../../core/services/auth.store';
import { RequestsStore, type RequestItem } from '../../../core/services/requests.store';
import { ToastService } from '../../../core/services/toast';
import { LocationService, accuracyText } from '../../../core/services/geolocation';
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

  constructor() { this.load(); }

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
    } catch (e) {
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

    try {
      let r: { id: number; reference: string };
      try {
        r = await this.store.create(withPoint ?? withoutPoint);
      } catch (e) {
        // A refused position must not cost the SOS: retry once on the district.
        if (!withPoint || !(e as ApiError).fieldErrors) throw e;
        point = null;
        r = await this.store.create(withoutPoint);
      }
      this.sosOpen.set(false);
      this.toast.error('SOS sent', `${r.reference} was filed as a critical rescue request ` +
        (point ? `${point.how}.` : `at the centre of ${user.district}. Keep your phone on: ` +
          `the volunteer who accepts it will call you to find out exactly where you are.`));
      this.router.navigate(['/requests', r.id]);
    } catch (e) {
      this.toast.error('Could not send SOS', (e as ApiError).message);
    } finally {
      this.sosBusy.set(false);
      this.sosStatus.set('');
    }
  }
}
