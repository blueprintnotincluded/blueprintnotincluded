import { Injectable } from "@angular/core";
import { HttpClient } from "@angular/common/http";

import { Observable, Subject } from "rxjs";
import { catchError, map } from "rxjs/operators";

export interface UserDetails {
  _id: string;
  email: string;
  username: string;
  exp: number;
  role?: string;
}

export type LoginResult =
  | { kind: "success"; token: string }
  | { kind: "legacy_account" }
  // Registered, but the emailed code was never entered. `userId` is what the
  // verify page needs; absent when the server could not find it.
  | { kind: "email_verification_required"; userId?: string }
  // Nothing was said about the password: the server, the sign-in provider or
  // the network failed.
  | { kind: "unavailable" }
  | { kind: "invalid_credentials" };

export interface DevUserInfo {
  username: string;
  email: string;
  role: string | null;
}

// GET /api/auth/mode. devUsers/devPassword are only ever populated in local
// mode — a workos-mode response always has devUsers: [] and no devPassword,
// so the local-only picker literal never reaches the production bundle as data.
export interface AuthModeResponse {
  mode: "workos" | "local";
  devUsers: DevUserInfo[];
  devPassword?: string;
}

@Injectable()
export class AuthenticationService {
  private static localStorage: string = "blueprintnotincluded-token";

  private token: string = "";

  // Fired whenever a token is stored — every login-completion component
  // (password, magic-link, email-verification) funnels through saveToken,
  // so this is the one place a session actually starts. Session-scoped
  // services (theme, content locale) need this because login completes via
  // an in-SPA route navigation (`router.navigate(["/"])`), never a full page
  // reload — so AppComponent.ngOnInit's one-shot "am I logged in" check
  // never re-runs after login, and without this signal, account state
  // (and, for content locale, adopting a pre-login local declaration into
  // the account) would only ever load on the NEXT hard refresh.
  private readonly sessionEstablished = new Subject<void>();
  readonly sessionEstablished$ = this.sessionEstablished.asObservable();

  constructor(private http: HttpClient) {}

  public saveToken(token: string): void {
    localStorage.setItem(AuthenticationService.localStorage, token);
    this.token = token;
    this.sessionEstablished.next();
  }

  public getToken(): string {
    if (!this.token) {
      this.token =
        localStorage.getItem(AuthenticationService.localStorage) || "";
    }
    return this.token;
  }

  public getUserDetails(): UserDetails | null {
    const token = this.getToken();
    if (!token) return null;
    try {
      const segment = token.split(".")[1];
      if (!segment) throw new Error("missing segment");
      const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
      const payload = window.atob(base64);
      return JSON.parse(payload);
    } catch {
      localStorage.removeItem(AuthenticationService.localStorage);
      this.token = "";
      return null;
    }
  }

  public isLoggedIn(): boolean {
    const user = this.getUserDetails();
    if (user) {
      return user.exp > Date.now() / 1000;
    } else {
      return false;
    }
  }

  public logout(): void {
    this.token = "";
    window.localStorage.removeItem(AuthenticationService.localStorage);
  }

  /**
   * End the session that `token` belonged to, and no other. For a token the
   * server has rejected for good (its account is deleted): this tab forgets
   * it, but the stored one is only removed if it is still that token —
   * another tab may have signed in as someone else since, and storage is
   * shared between tabs.
   */
  public endSessionOf(token: string): void {
    if (!token) return;
    if (this.token === token) this.token = "";
    if (
      window.localStorage.getItem(AuthenticationService.localStorage) === token
    ) {
      window.localStorage.removeItem(AuthenticationService.localStorage);
    }
  }

  // ─── Where to go after logging in ──────────────────────────────────────

  // The login page is a separate route, so sending someone there from the
  // editor means leaving the editor. The editor passes `returnTo` on the
  // /login link and the login page parks it here; every login-completion
  // path then consumes it. sessionStorage, not a query string threaded
  // through register → verify-email: it survives that chain in the same tab
  // and is naturally absent in the tab a magic-link email opens.
  private static readonly returnToKey = "bpni-login-return-to";

  public rememberReturnTo(path: string | null | undefined): void {
    const safe = AuthenticationService.safeReturnTo(path);
    try {
      if (safe == null)
        sessionStorage.removeItem(AuthenticationService.returnToKey);
      else sessionStorage.setItem(AuthenticationService.returnToKey, safe);
    } catch {
      // Private mode: login then simply lands on the home page.
    }
  }

  public consumeReturnTo(): string {
    let stored: string | null = null;
    try {
      stored = sessionStorage.getItem(AuthenticationService.returnToKey);
      sessionStorage.removeItem(AuthenticationService.returnToKey);
    } catch {
      stored = null;
    }
    return AuthenticationService.safeReturnTo(stored) ?? "/";
  }

  // Only an in-app path: a protocol-relative "//evil" or a full URL would
  // turn the login page into an open redirect.
  static safeReturnTo(path: string | null | undefined): string | null {
    if (typeof path !== "string") return null;
    if (!path.startsWith("/")) return null;
    if (path.startsWith("//") || path.startsWith("/\\")) return null;
    return path;
  }

  // ─── Auth methods ─────────────────────────────────────────────────────────

  public loginWithPassword(
    email: string,
    password: string,
  ): Observable<LoginResult> {
    return this.http
      .post<{ token: string }>("/api/auth/login", { email, password })
      .pipe(
        map((res) => ({ kind: "success" as const, token: res.token })),
        catchError((err) => {
          const error = err?.error?.error;
          if (error === "legacy_account") {
            return [{ kind: "legacy_account" as const }];
          }
          if (error === "email_verification_required") {
            const userId = err?.error?.userId;
            return [
              {
                kind: "email_verification_required" as const,
                ...(typeof userId === "string" ? { userId } : {}),
              },
            ];
          }
          // 0 is a request that never got an answer. A 4xx is the server
          // saying something about the request; anything else is a fault.
          const status = err?.status;
          if (
            typeof status !== "number" ||
            status === 0 ||
            status === 429 ||
            status >= 500
          ) {
            return [{ kind: "unavailable" as const }];
          }
          return [{ kind: "invalid_credentials" as const }];
        }),
      );
  }

  public registerWithPassword(
    email: string,
    password: string,
    username: string,
  ): Observable<{ message: string; userId?: string; token?: string }> {
    return this.http.post<{ message: string; userId?: string; token?: string }>(
      "/api/auth/register",
      { email, password, username },
    );
  }

  // Local mode returns a token immediately (no email verification); workos
  // mode returns devUsers: [] and no devPassword.
  public getAuthMode(): Observable<AuthModeResponse> {
    return this.http.get<AuthModeResponse>("/api/auth/mode");
  }

  public verifyEmail(
    code: string,
    userId: string,
  ): Observable<{ token: string }> {
    return this.http.post<{ token: string }>("/api/auth/verify-email", {
      code,
      userId,
    });
  }

  // Always succeeds for a well-formed request: the server does not say
  // whether the id is an account that still needs verifying.
  public resendVerification(userId: string): Observable<void> {
    return this.http
      .post<void>("/api/auth/resend-verification", { userId })
      .pipe(map(() => undefined));
  }

  public sendMagicLink(email: string): Observable<void> {
    return this.http
      .post<void>("/api/auth/send-magic", { email })
      .pipe(map(() => undefined));
  }

  public verifyMagicCode(
    code: string,
    email: string,
  ): Observable<{ token: string }> {
    return this.http.post<{ token: string }>("/api/auth/verify-magic", {
      code,
      email,
    });
  }

  public forgotPassword(email: string): Observable<void> {
    return this.http
      .post<void>("/api/auth/forgot-password", { email })
      .pipe(map(() => undefined));
  }

  public resetPasswordWithToken(
    token: string,
    newPassword: string,
  ): Observable<void> {
    return this.http
      .post<void>("/api/auth/reset-password", { token, newPassword })
      .pipe(map(() => undefined));
  }
}
