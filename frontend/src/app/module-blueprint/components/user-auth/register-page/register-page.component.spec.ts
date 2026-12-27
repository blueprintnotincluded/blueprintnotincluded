import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NO_ERRORS_SCHEMA } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { RouterTestingModule } from "@angular/router/testing";
import { ActivatedRoute, Router } from "@angular/router";
import { of, throwError } from "rxjs";
import { PasswordModule } from "primeng/password";

import { RegisterPageComponent } from "./register-page.component";
import { AuthenticationService } from "../../../services/authentification-service";

describe("RegisterPageComponent", () => {
  let component: RegisterPageComponent;
  let fixture: ComponentFixture<RegisterPageComponent>;
  let mockAuth: any;
  let mockRouter: any;

  beforeEach(async () => {
    mockAuth = {
      registerWithPassword: vi.fn(),
      saveToken: vi.fn(),
      rememberReturnTo: vi.fn(),
      consumeReturnTo: vi.fn(() => "/"),
      getAuthMode: vi
        .fn()
        .mockReturnValue(of({ mode: "workos", devUsers: [] })),
    };
    mockRouter = {
      navigate: vi.fn(),
      navigateByUrl: vi.fn(),
      // What a rendered routerLink asks of the router.
      events: of(),
      createUrlTree: vi.fn(() => ({})),
      serializeUrl: vi.fn(() => "/"),
    };

    await TestBed.configureTestingModule({
      declarations: [RegisterPageComponent],
      // PasswordModule: the template binds ngModel to p-password, which
      // needs the real control to render.
      imports: [
        FormsModule,
        PasswordModule,
        RouterTestingModule.withRoutes([]),
      ],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        { provide: AuthenticationService, useValue: mockAuth },
        { provide: Router, useValue: mockRouter },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParams: {} } },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(RegisterPageComponent);
    component = fixture.componentInstance;
  });

  describe("submit", () => {
    it("does nothing when email is empty", () => {
      component.username = "alice";
      component.password = "pass";
      component.email = "";
      component.submit();
      expect(mockAuth.registerWithPassword).not.toHaveBeenCalled();
    });

    it("does nothing when password is empty", () => {
      component.username = "alice";
      component.email = "a@b.com";
      component.password = "";
      component.submit();
      expect(mockAuth.registerWithPassword).not.toHaveBeenCalled();
    });

    it("does nothing when username is empty", () => {
      component.username = "";
      component.email = "a@b.com";
      component.password = "pass";
      component.submit();
      expect(mockAuth.registerWithPassword).not.toHaveBeenCalled();
    });

    it("navigates to verify-email on success", () => {
      component.email = "a@b.com";
      component.password = "pass";
      component.username = "alice";
      mockAuth.registerWithPassword.mockReturnValue(
        of({ message: "ok", userId: "u1" }),
      );
      component.submit();
      expect(mockRouter.navigate).toHaveBeenCalledWith(["/auth/verify-email"], {
        queryParams: { userId: "u1" },
      });
      expect(component.loading).toBe(false);
    });

    it("sets errorMessage from server error title", () => {
      component.email = "a@b.com";
      component.password = "pass";
      component.username = "alice";
      const serverErr = {
        error: { errors: [{ title: "Email already in use" }] },
      };
      mockAuth.registerWithPassword.mockReturnValue(
        throwError(() => serverErr),
      );
      component.submit();
      expect(component.errorMessage).toBe("Email already in use");
      expect(component.loading).toBe(false);
    });

    it("sets fallback error message when server provides no title", () => {
      component.email = "a@b.com";
      component.password = "pass";
      component.username = "alice";
      mockAuth.registerWithPassword.mockReturnValue(throwError(() => ({})));
      component.submit();
      expect(component.errorMessage).toBeTruthy();
      expect(component.loading).toBe(false);
    });

    it("logs in directly when the response carries a token (local mode)", () => {
      component.email = "a@b.com";
      component.password = "pass";
      component.username = "alice";
      mockAuth.registerWithPassword.mockReturnValue(
        of({ message: "Account created.", token: "jwt" }),
      );
      mockAuth.consumeReturnTo.mockReturnValue("/editor?save=1");
      component.submit();
      expect(mockAuth.saveToken).toHaveBeenCalledWith("jwt");
      expect(mockRouter.navigateByUrl).toHaveBeenCalledWith("/editor?save=1");
      expect(component.loading).toBe(false);
    });
  });

  describe("ngOnInit", () => {
    it("picks up local mode from the auth-mode response", () => {
      mockAuth.getAuthMode.mockReturnValue(of({ mode: "local", devUsers: [] }));
      component.ngOnInit();
      expect(component.authMode).toBe("local");
    });

    it("stays in workos mode when the auth-mode request fails", () => {
      mockAuth.getAuthMode.mockReturnValue(
        throwError(() => new Error("network")),
      );
      component.ngOnInit();
      expect(component.authMode).toBe("workos");
    });
  });

  describe("password requirements", () => {
    it("states the minimum length before anything is submitted", () => {
      fixture.detectChanges();
      const hint = fixture.nativeElement.querySelector("#password-hint");
      expect(hint.textContent).toContain("At least 10 characters");
    });

    it("shows every reason the server gives for refusing a password", () => {
      component.email = "a@b.com";
      component.password = "hunter2";
      component.username = "alice";
      const title =
        "Please choose a different password. It needs at least 10 characters. It has appeared in a data breach, so it is not safe to use.";
      mockAuth.registerWithPassword.mockReturnValue(
        throwError(() => ({ status: 422, error: { errors: [{ title }] } })),
      );
      component.submit();
      fixture.detectChanges();
      const shown = fixture.nativeElement.querySelector(".auth-error");
      expect(shown.textContent.trim()).toBe(title);
    });
  });
});
