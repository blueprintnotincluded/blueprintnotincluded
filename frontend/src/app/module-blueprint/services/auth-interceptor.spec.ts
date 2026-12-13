import { TestBed } from "@angular/core/testing";
import {
  HttpTestingController,
  provideHttpClientTesting,
} from "@angular/common/http/testing";
import {
  HTTP_INTERCEPTORS,
  HttpClient,
  provideHttpClient,
  withInterceptorsFromDi,
} from "@angular/common/http";

import { AuthInterceptor } from "./auth-interceptor";
import { AuthenticationService } from "./authentification-service";

describe("AuthInterceptor", () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let authService: AuthenticationService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        AuthenticationService,
        {
          provide: HTTP_INTERCEPTORS,
          useClass: AuthInterceptor,
          multi: true,
        },
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    authService = TestBed.inject(AuthenticationService);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it("attaches the bearer token to an /api/ request when logged in", () => {
    authService.saveToken("token123");
    http.get("/api/users/me/theme-preference").subscribe();
    const req = httpMock.expectOne("/api/users/me/theme-preference");
    expect(req.request.headers.get("Authorization")).toBe("Bearer token123");
    req.flush({});
  });

  it("sends no Authorization header when logged out", () => {
    http.get("/api/users/me/theme-preference").subscribe();
    const req = httpMock.expectOne("/api/users/me/theme-preference");
    expect(req.request.headers.has("Authorization")).toBe(false);
    req.flush({});
  });

  // A third-party URL can carry /api/ in its path too; only same-origin
  // /api/ requests may get the token
  it("leaves a request that is not same-origin /api/ untouched even when logged in", () => {
    authService.saveToken("token123");
    http.get("/other/thing").subscribe();
    http.get("https://third-party.example/api/x").subscribe();
    for (const url of ["/other/thing", "https://third-party.example/api/x"]) {
      const req = httpMock.expectOne(url);
      expect(req.request.headers.has("Authorization"), url).toBe(false);
      req.flush({});
    }
  });

  it("does not overwrite an Authorization header a caller already set", () => {
    authService.saveToken("token123");
    http
      .get("/api/getblueprintsSecure", {
        headers: { Authorization: "Bearer explicit-token" },
      })
      .subscribe();
    const req = httpMock.expectOne("/api/getblueprintsSecure");
    expect(req.request.headers.get("Authorization")).toBe(
      "Bearer explicit-token",
    );
    req.flush({});
  });

  describe("a token whose account has been deleted", () => {
    it("is dropped when the server says so", () => {
      authService.saveToken("token123");
      let failed = false;
      http.get("/api/feed").subscribe({ error: () => (failed = true) });
      httpMock
        .expectOne("/api/feed")
        .flush(
          { error: "account_deleted" },
          { status: 401, statusText: "Unauthorized" },
        );
      // The caller still sees the failure; the session is simply over.
      expect(failed).toBe(true);
      expect(authService.getToken()).toBe("");
      expect(authService.isLoggedIn()).toBe(false);
    });

    it("does not end a different session that began while the request was out", () => {
      authService.saveToken("token-of-deleted-account");
      http.get("/api/feed").subscribe({ error: () => {} });
      const pending = httpMock.expectOne("/api/feed");
      // Signed in as someone else before the answer arrived.
      authService.saveToken("token-of-another-account");
      pending.flush(
        { error: "account_deleted" },
        { status: 401, statusText: "Unauthorized" },
      );
      expect(authService.getToken()).toBe("token-of-another-account");
    });

    it("leaves alone a token another tab has stored since", () => {
      authService.saveToken("token-of-deleted-account");
      http.get("/api/feed").subscribe({ error: () => {} });
      const pending = httpMock.expectOne("/api/feed");
      // Another tab signs in: storage changes, this tab's memory does not.
      localStorage.setItem(
        "blueprintnotincluded-token",
        "token-from-another-tab",
      );
      pending.flush(
        { error: "account_deleted" },
        { status: 401, statusText: "Unauthorized" },
      );
      expect(localStorage.getItem("blueprintnotincluded-token")).toBe(
        "token-from-another-tab",
      );
      // This tab drops the dead token and picks up the stored session.
      expect(authService.getToken()).toBe("token-from-another-tab");
    });

    it("is kept on any other 401", () => {
      authService.saveToken("token123");
      http.get("/api/feed").subscribe({ error: () => {} });
      httpMock
        .expectOne("/api/feed")
        .flush(
          { error: "invalid_credentials" },
          { status: 401, statusText: "Unauthorized" },
        );
      expect(authService.getToken()).toBe("token123");
    });
  });
});
