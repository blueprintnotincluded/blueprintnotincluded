import { Injectable } from "@angular/core";
import {
  HttpEvent,
  HttpHandler,
  HttpInterceptor,
  HttpRequest,
} from "@angular/common/http";
import { Observable, throwError } from "rxjs";
import { catchError } from "rxjs/operators";
import { AuthenticationService } from "./authentification-service";

/**
 * Attaches the bearer token to same-origin /api/ requests that don't already
 * carry an Authorization header.
 *
 * Services that need to choose between an anonymous and an authenticated
 * variant of an endpoint (blueprint-service, user-service) keep doing that
 * explicitly — this exists for services that only ever call an authenticated
 * endpoint and simply never attached the header at all: theme.service.ts and
 * content-locale.service.ts both 401'd on every request for exactly that
 * reason, invisible until something actually triggered the call. Scoped to
 * `/api/` so a token can never leak onto an absolute, third-party URL.
 *
 * It also ends the session when the server says the account behind the token
 * has been deleted (401 `account_deleted`): the tab that did the deleting
 * signs itself out, but any other tab or device still holds a token that
 * looks valid for days. The first request it makes drops it. Only the session
 * that made the request: an answer that arrives after the person has signed in
 * as someone else, in this tab or another, must not sign that account out.
 */
@Injectable()
export class AuthInterceptor implements HttpInterceptor {
  constructor(private authService: AuthenticationService) {}

  intercept(
    req: HttpRequest<unknown>,
    next: HttpHandler,
  ): Observable<HttpEvent<unknown>> {
    if (!req.url.startsWith("/api/")) return next.handle(req);

    let outgoing = req;
    if (!req.headers.has("Authorization")) {
      const token = this.authService.getToken();
      if (token) {
        outgoing = req.clone({
          setHeaders: { Authorization: `Bearer ${token}` },
        });
      }
    }
    const sent = outgoing.headers.get("Authorization") ?? "";
    return next.handle(outgoing).pipe(
      catchError((err) => {
        if (
          err?.status === 401 &&
          err?.error?.error === "account_deleted" &&
          sent.startsWith("Bearer ")
        ) {
          this.authService.endSessionOf(sent.slice("Bearer ".length));
        }
        return throwError(() => err);
      }),
    );
  }
}
