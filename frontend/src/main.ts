import { isDevMode } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

bootstrapApplication(App, appConfig)
  .catch((err) => console.error(err));

// The app must open without a connection, so an SOS can still go out by text.
if ('serviceWorker' in navigator && !isDevMode()) {
  navigator.serviceWorker.register('/sw.js').catch(e => console.warn('Offline mode unavailable', e));
}
