import { Component, inject, signal, HostListener, OnInit, OnDestroy } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { Header } from '../header/header';
import { Sidebar } from '../sidebar/sidebar';
import { Footer } from '../footer/footer';
import { Toasts } from '../../shared/toasts';
import { NotificationStore } from '../../core/services/notifications.store';
import { ReferenceStore } from '../../core/services/reference.store';
import { RequestsStore } from '../../core/services/requests.store';
import { ToastService } from '../../core/services/toast';
import type { ApiError } from '../../core/services/api';

@Component({
  selector: 'app-main-layout',
  imports: [RouterOutlet, Header, Sidebar, Footer, Toasts],
  templateUrl: './main-layout.html',
  styleUrl: './main-layout.scss',
})
export class MainLayout implements OnInit, OnDestroy {
  private notifications = inject(NotificationStore);
  private ref = inject(ReferenceStore);
  private requests = inject(RequestsStore);
  private toast = inject(ToastService);
  private router = inject(Router);

  readonly sidebarOpen = signal(true);
  readonly isMobile = signal(false);

  ngOnInit(): void {
    this.onResize();
    this.ref.load();
    this.notifications.startPolling();
    this.sendSavedSos();
  }

  ngOnDestroy(): void {
    this.notifications.stopPolling();
  }

  @HostListener('window:resize')
  onResize(): void {
    const mobile = window.innerWidth < 1024;
    this.isMobile.set(mobile);
    this.sidebarOpen.set(!mobile);
  }

  /** An SOS saved while offline goes out the moment the connection is back, on whatever page. */
  @HostListener('window:online')
  async sendSavedSos(): Promise<void> {
    try {
      const r = await this.requests.sendSavedSos();
      if (!r) return;
      this.toast.error('SOS sent', r.duplicate
        ? `Your saved SOS was already with us as ${r.reference}.`
        : `Your saved SOS reached us as ${r.reference}. Volunteers near you are being alerted.`);
      this.router.navigate(['/requests', r.id]);
    } catch (e) {
      this.toast.error('Your saved SOS was not accepted', (e as ApiError).message);
    }
  }

  toggleSidebar(): void { this.sidebarOpen.update(v => !v); }
}
