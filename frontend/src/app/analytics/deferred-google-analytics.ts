import { DOCUMENT } from "@angular/common";
import { APP_INITIALIZER, Provider, isDevMode } from "@angular/core";
import {
  IGoogleAnalyticsSettings,
  NGX_GOOGLE_ANALYTICS_SETTINGS_TOKEN,
  NGX_GTAG_FN,
} from "ngx-google-analytics";

// Google Analytics, started the way NgxGoogleAnalyticsModule.forRoot starts it,
// except that the gtag.js script (197 KB) is added after the page, not while
// the app boots: two seconds after the window's load event, at the browser's
// next idle moment. The load event alone is too early. It fires when the app's
// own files are in, before the first blueprints and their previews have been
// asked for.
//
// `gtag()` only pushes onto `dataLayer`, and the script works through what is
// queued there, in order, when it arrives. So the first page view (the `config`
// command), route changes and events sent before then still reach Google, a
// moment later. What is lost is a visit that ends inside those two seconds.

/** From the window's load event to looking for an idle moment. */
export const ANALYTICS_DELAY_AFTER_LOAD_MS = 2000;

/** How long to wait for an idle moment before adding the script regardless. */
export const ANALYTICS_IDLE_TIMEOUT_MS = 2000;

type GtagFn = (...args: unknown[]) => void;

/**
 * Runs `run` once: after the window's load event, the delay above, and then
 * an idle moment.
 */
export function afterPageLoad(win: Window, run: () => void) {
  const whenIdle = () => {
    if (typeof win.requestIdleCallback === "function")
      win.requestIdleCallback(() => run(), {
        timeout: ANALYTICS_IDLE_TIMEOUT_MS,
      });
    // Safari has no requestIdleCallback.
    else run();
  };
  const afterDelay = () =>
    win.setTimeout(whenIdle, ANALYTICS_DELAY_AFTER_LOAD_MS);
  if (win.document.readyState === "complete") afterDelay();
  else win.addEventListener("load", afterDelay, { once: true });
}

export function deferredGoogleAnalyticsInitializer(
  settings: IGoogleAnalyticsSettings,
  gtag: GtagFn | null,
  document: Document,
) {
  return async () => {
    if (!settings.trackingCode) {
      if (!isDevMode())
        console.error(
          "Empty tracking code for Google Analytics. Make sure to provide one when initializing Google Analytics.",
        );
      return;
    }
    const win = document.defaultView;
    if (!gtag || !win) return;

    // These two first, as the library sends them: everything queued after
    // them is read against this configuration.
    gtag("js", new Date());
    gtag("config", settings.trackingCode);
    for (const command of settings.initCommands ?? [])
      gtag(command.command, ...command.values);

    afterPageLoad(win, () => {
      const script = document.createElement("script");
      script.async = true;
      script.src =
        settings.uri ||
        `https://www.googletagmanager.com/gtag/js?id=${settings.trackingCode}`;
      if (settings.nonce) script.setAttribute("nonce", settings.nonce);
      document.head.appendChild(script);
    });
  };
}

/** In place of `NgxGoogleAnalyticsModule.forRoot(trackingCode)`. */
export function provideDeferredGoogleAnalytics(
  trackingCode: string,
): Provider[] {
  return [
    {
      provide: NGX_GOOGLE_ANALYTICS_SETTINGS_TOKEN,
      useValue: { trackingCode } as IGoogleAnalyticsSettings,
    },
    {
      provide: APP_INITIALIZER,
      multi: true,
      useFactory: deferredGoogleAnalyticsInitializer,
      deps: [NGX_GOOGLE_ANALYTICS_SETTINGS_TOKEN, NGX_GTAG_FN, DOCUMENT],
    },
  ];
}
