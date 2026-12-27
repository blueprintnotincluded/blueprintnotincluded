import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NO_ERRORS_SCHEMA } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { RouterTestingModule } from "@angular/router/testing";
import { ActivatedRoute, Router } from "@angular/router";
import { of, Subject, throwError } from "rxjs";

import { VerifyEmailCallbackComponent } from "./verify-email-callback.component";
import { AuthenticationService } from "../../../services/authentification-service";

describe("VerifyEmailCallbackComponent", () => {
  let component: VerifyEmailCallbackComponent;
  let fixture: ComponentFixture<VerifyEmailCallbackComponent>;
  let mockAuth: any;
  let mockRouter: any;
  let mockRoute: any;

  beforeEach(async () => {
    mockAuth = {
      verifyEmail: vi.fn(),
      resendVerification: vi.fn(),
      saveToken: vi.fn(),
      rememberReturnTo: vi.fn(),
      consumeReturnTo: vi.fn(() => "/"),
    };
    mockRouter = {
      navigate: vi.fn(),
      navigateByUrl: vi.fn(),
      // What a rendered routerLink asks of the router.
      events: of(),
      createUrlTree: vi.fn(() => ({})),
      serializeUrl: vi.fn(() => "/"),
    };
    mockRoute = { snapshot: { queryParams: { userId: "u123" } } };

    await TestBed.configureTestingModule({
      declarations: [VerifyEmailCallbackComponent],
      imports: [FormsModule, RouterTestingModule.withRoutes([])],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        { provide: AuthenticationService, useValue: mockAuth },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: mockRoute },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(VerifyEmailCallbackComponent);
    component = fixture.componentInstance;
  });

  describe("ngOnInit", () => {
    it("reads userId from query params", () => {
      component.ngOnInit();
      expect(component.userId).toBe("u123");
    });
  });

  describe("submit", () => {
    beforeEach(() => {
      component.ngOnInit();
    });

    it("does nothing when code is empty", () => {
      component.code = "";
      component.submit();
      expect(mockAuth.verifyEmail).not.toHaveBeenCalled();
    });

    it("does nothing when userId is empty", () => {
      component.userId = "";
      component.code = "valid-code";
      component.submit();
      expect(mockAuth.verifyEmail).not.toHaveBeenCalled();
    });

    it("saves token and navigates where the auth service says (returnTo) on success", () => {
      component.code = "code456";
      mockAuth.verifyEmail.mockReturnValue(of({ token: "jwt" }));
      mockAuth.consumeReturnTo.mockReturnValue("/editor?save=1");
      component.submit();
      expect(mockAuth.verifyEmail).toHaveBeenCalledWith("code456", "u123");
      expect(mockAuth.saveToken).toHaveBeenCalledWith("jwt");
      expect(mockRouter.navigateByUrl).toHaveBeenCalledWith("/editor?save=1");
    });

    it("clears the 'new code sent' notice once a code is submitted", () => {
      component.code = "code456";
      component.resendMessage = "We sent a new code.";
      mockAuth.verifyEmail.mockReturnValue(
        throwError(() => new Error("expired")),
      );
      component.submit();
      expect(component.resendMessage).toBe("");
    });

    it("sets errorMessage on invalid/expired code", () => {
      component.code = "bad-code";
      mockAuth.verifyEmail.mockReturnValue(
        throwError(() => new Error("expired")),
      );
      component.submit();
      expect(component.errorMessage).toBeTruthy();
      expect(component.loading).toBe(false);
    });
  });

  describe("resend", () => {
    beforeEach(() => {
      component.ngOnInit();
    });

    it("asks for a new code for this account and says so", () => {
      mockAuth.resendVerification.mockReturnValue(of(undefined));
      component.errorMessage = "That code is wrong or has expired.";
      component.resend();
      expect(mockAuth.resendVerification).toHaveBeenCalledWith("u123");
      expect(component.resendMessage).toContain("new code");
      // The server's 200 does not mean a code went out.
      expect(component.resendMessage).not.toContain("We sent");
      expect(component.errorMessage).toBe("");
      expect(component.resending).toBe(false);
    });

    it("reports a failure without claiming a code was sent", () => {
      mockAuth.resendVerification.mockReturnValue(
        throwError(() => new Error("503")),
      );
      component.resend();
      expect(component.resendMessage).toBe("");
      expect(component.errorMessage).toBeTruthy();
      expect(component.resending).toBe(false);
    });

    it("does nothing without a userId", () => {
      component.userId = "";
      component.resend();
      expect(mockAuth.resendVerification).not.toHaveBeenCalled();
    });

    it("does not send twice while a request is under way", () => {
      const response$ = new Subject<void>();
      mockAuth.resendVerification.mockReturnValue(response$.asObservable());
      component.resend();
      component.resend();
      expect(mockAuth.resendVerification).toHaveBeenCalledTimes(1);
    });
  });

  describe("template", () => {
    const text = () => fixture.nativeElement.textContent as string;

    it("offers the form and a new code when it knows the account", () => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector("form")).toBeTruthy();
      const button = fixture.nativeElement.querySelector(".link-button");
      expect(button.textContent).toContain("Send a new code");
      mockAuth.resendVerification.mockReturnValue(of(undefined));
      button.click();
      expect(mockAuth.resendVerification).toHaveBeenCalledWith("u123");
    });

    it("explains the stop when it arrived from the login page", () => {
      mockRoute.snapshot.queryParams = { userId: "u123", from: "login" };
      fixture.detectChanges();
      expect(text()).toContain("hasn't been verified yet");
    });

    it("points back to log in, with no dead form, when there is no userId", () => {
      mockRoute.snapshot.queryParams = {};
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector("form")).toBeNull();
      expect(text()).toContain("Log in with your email and password");
    });
  });
});
