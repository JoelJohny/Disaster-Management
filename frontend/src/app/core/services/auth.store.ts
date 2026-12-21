import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Api, type ApiError } from './api';

/** The last signed-in user, so the app still knows who you are with no connection. */
const USER_KEY = 'drms.user';
/** Cleared on sign-out along with the user: an SOS must never go out under the next person's name. */
export const PENDING_SOS_KEY = 'drms.pendingSos';

export type Role = 'ADMIN' | 'VOLUNTEER' | 'VICTIM' | 'DONOR';

export interface CurrentUser {
  id: number;
  fullName: string;
  email: string;
  phone: string;
  role: Role;
  district: string;
  isActive: boolean;
  approvalStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
  /** Saved home (victim) or base (volunteer), placed on a map. */
  homeLocation?: { latitude: number; longitude: number; label: string | null } | null;
  createdAt: string;
}

/**
 * The one place the signed-in user lives.
 *
 * Plain signals in an injectable service — the pattern every feature store in
 * this application copies. No NgRx: for a system this size it would be about
 * 200 lines of ceremony to replace roughly 30.
 */
@Injectable({ providedIn: 'root' })
export class AuthStore {
  private api = inject(Api);
  private router = inject(Router);

  private readonly _user = signal<CurrentUser | null>(null);
  private readonly _ready = signal(false);
  private readonly _remember = effect(() => {
    const u = this._user();
    // Not before restore() has read it: the empty start would erase the copy it needs.
    if (!this._ready()) return;
    try {
      if (u) localStorage.setItem(USER_KEY, JSON.stringify(u)); else localStorage.removeItem(USER_KEY);
    } catch { /* private mode: offline restore is lost, nothing else */ }
  });

  readonly user = this._user.asReadonly();
  readonly ready = this._ready.asReadonly();

  readonly isAuthenticated = computed(() => this._user() !== null);
  readonly role = computed(() => this._user()?.role ?? null);
  readonly isAdmin = computed(() => this.role() === 'ADMIN');
  readonly isVolunteer = computed(() => this.role() === 'VOLUNTEER');
  readonly isVictim = computed(() => this.role() === 'VICTIM');
  readonly isDonor = computed(() => this.role() === 'DONOR');
  readonly isApprovedVolunteer = computed(
    () => this.isVolunteer() && this._user()?.approvalStatus === 'APPROVED',
  );
  readonly initials = computed(() => {
    const n = this._user()?.fullName ?? '';
    return n.split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0]).join('').toUpperCase() || '?';
  });

  /** Where this role belongs when it lands on "/". */
  readonly home = computed(() => {
    switch (this.role()) {
      case 'ADMIN':     return '/dashboard';
      case 'VOLUNTEER': return '/volunteer/dashboard';
      case 'VICTIM':    return '/victim/dashboard';
      case 'DONOR':     return '/donor/dashboard';
      default:          return '/auth/login';
    }
  });

  /**
   * Called once before the router starts. Without it, every guard would bounce
   * an already-signed-in user to the login page on a page refresh.
   */
  async restore(): Promise<void> {
    try {
      const r = await firstValueFrom(this.api.get<{ user: CurrentUser | null }>('/auth/me'));
      this._user.set(r.user);
    } catch (e) {
      // No connection is not a sign-out: keep the last user, so the SOS card is reachable.
      this._user.set((e as ApiError).status === 0 ? JSON.parse(localStorage.getItem(USER_KEY) ?? 'null') : null);
    } finally {
      this._ready.set(true);
    }
  }

  async login(email: string, password: string): Promise<void> {
    const r = await firstValueFrom(
      this.api.post<{ user: CurrentUser }>('/auth/login', { email, password }),
    );
    this._user.set(r.user);
  }

  async register(payload: Record<string, unknown>): Promise<void> {
    const r = await firstValueFrom(
      this.api.post<{ user: CurrentUser }>('/auth/register', payload),
    );
    this._user.set(r.user);
  }

  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.api.post('/auth/logout'));
    } finally {
      this._user.set(null);
      localStorage.removeItem(PENDING_SOS_KEY);
      this.router.navigateByUrl('/auth/login');
    }
  }

  setUser(u: CurrentUser | null) { this._user.set(u); }
}
