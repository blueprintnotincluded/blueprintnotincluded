import { of, Subject, throwError } from "rxjs";

import { DialogDeleteAccountComponent } from "./dialog-delete-account.component";

class TestableDialog extends DialogDeleteAccountComponent {
  left = 0;
  protected override leave(): void {
    this.left++;
  }
}

describe("DialogDeleteAccountComponent", () => {
  let component: TestableDialog;
  let authService: any;
  let userService: any;

  beforeEach(() => {
    authService = {
      getUserDetails: vi.fn().mockReturnValue({ email: "Dupe@Example.com" }),
      getAuthMode: vi.fn().mockReturnValue(of({ mode: "workos" })),
      sendMagicLink: vi.fn().mockReturnValue(of(undefined)),
      logout: vi.fn(),
    };
    userService = {
      deleteAccount: vi
        .fn()
        .mockReturnValue(of({ deleted: true, contentRemoved: true })),
    };
    component = new TestableDialog(authService, userService);
    component.open();
  });

  describe("the delete button", () => {
    it("stays disabled until the account's own address is typed and a credential given", () => {
      expect(component.canDelete).toBe(false);

      component.password = "hunter2";
      expect(component.canDelete).toBe(false);

      component.emailInput = "someone-else@example.com";
      expect(component.canDelete).toBe(false);

      // Case and stray spaces are not what the check is about.
      component.emailInput = "  dupe@example.COM ";
      expect(component.canDelete).toBe(true);

      component.password = "";
      expect(component.canDelete).toBe(false);
    });

    it("does nothing while disabled", () => {
      component.emailInput = "dupe@example.com";
      component.confirm();
      expect(userService.deleteAccount).not.toHaveBeenCalled();
    });
  });

  describe("opening", () => {
    it("starts from nothing every time", () => {
      component.emailInput = "dupe@example.com";
      component.password = "hunter2";
      component.error = "old error";
      component.proof = "code";
      component.open();
      expect(component.emailInput).toBe("");
      expect(component.password).toBe("");
      expect(component.error).toBe("");
      expect(component.proof).toBe("password");
      expect(component.visible).toBe(true);
    });

    it("offers no mailed code in local auth mode, which has no mail", () => {
      authService.getAuthMode.mockReturnValue(of({ mode: "local" }));
      component.open();
      expect(component.codeAvailable).toBe(false);
    });
  });

  describe("deleting with a password", () => {
    beforeEach(() => {
      component.emailInput = " dupe@example.com ";
      component.password = "hunter2";
    });

    it("sends the typed address and the password, then signs out", () => {
      component.confirm();
      expect(userService.deleteAccount).toHaveBeenCalledWith({
        confirmEmail: "dupe@example.com",
        password: "hunter2",
      });
      expect(authService.logout).toHaveBeenCalled();
      expect(component.state).toBe("done");
      expect(component.password).toBe("");
      // Still on the page until the person has read the confirmation.
      expect(component.left).toBe(0);
    });

    it("leaves the site when the confirmation is closed, however it is closed", () => {
      component.confirm();
      component.close();
      expect(component.left).toBe(1);

      component.open();
      component.emailInput = "dupe@example.com";
      component.password = "hunter2";
      component.confirm();
      component.onHide(); // the dialog's own X, or Escape
      expect(component.left).toBe(2);
    });

    it("does not leave when the dialog is closed without deleting", () => {
      component.close();
      expect(component.visible).toBe(false);
      expect(component.left).toBe(0);
      expect(authService.logout).not.toHaveBeenCalled();
    });

    it("says what was wrong and stays signed in when the server refuses", () => {
      userService.deleteAccount.mockReturnValue(
        throwError(() => ({
          status: 401,
          error: { error: "invalid_credentials" },
        })),
      );
      component.confirm();
      expect(component.state).toBe("idle");
      expect(component.error).toContain("password");
      expect(authService.logout).not.toHaveBeenCalled();

      userService.deleteAccount.mockReturnValue(
        throwError(() => ({ status: 500, error: {} })),
      );
      component.confirm();
      expect(component.error).not.toBe("");
      expect(component.state).toBe("idle");
    });

    it("says so when the account is gone but its content is not down yet", () => {
      component.confirm();
      expect(component.content).toBe("removed");

      component.open();
      component.emailInput = "dupe@example.com";
      component.password = "hunter2";
      userService.deleteAccount.mockReturnValue(
        of({ deleted: true, contentRemoved: false }),
      );
      component.confirm();
      // Still deleted and signed out; the done state carries the warning.
      expect(component.state).toBe("done");
      expect(component.content).toBe("pending");

      component.open();
      expect(component.content).toBe("removed");
    });

    it("does not call an unreachable sign-in check a wrong password", () => {
      userService.deleteAccount.mockReturnValue(
        throwError(() => ({
          status: 503,
          error: { error: "verification_unavailable" },
        })),
      );
      component.confirm();
      expect(component.state).toBe("idle");
      expect(component.error).toContain("try again");
      expect(component.error).not.toContain("password");
      expect(authService.logout).not.toHaveBeenCalled();
    });

    it("treats 'already deleted' as done: a retry after a lost response", () => {
      userService.deleteAccount.mockReturnValue(
        throwError(() => ({
          status: 401,
          error: { error: "account_deleted" },
        })),
      );
      component.confirm();
      expect(component.state).toBe("done");
      expect(authService.logout).toHaveBeenCalled();
      // The first answer, which said whether the content came down, never
      // arrived: the dialog does not claim to know.
      expect(component.content).toBe("unknown");
    });
  });

  describe("deleting with a mailed code", () => {
    it("mails a code to the account's own address and sends it instead of a password", () => {
      component.password = "half-typed";
      component.sendCode();
      expect(authService.sendMagicLink).toHaveBeenCalledWith(
        "Dupe@Example.com",
      );
      expect(component.proof).toBe("code");
      expect(component.codeState).toBe("sent");
      expect(component.password).toBe("");

      component.emailInput = "dupe@example.com";
      expect(component.canDelete).toBe(false);
      component.code = " 424242 ";
      expect(component.canDelete).toBe(true);

      component.confirm();
      expect(userService.deleteAccount).toHaveBeenCalledWith({
        confirmEmail: "dupe@example.com",
        code: "424242",
      });
    });

    it("does not claim a code was sent when the request failed", () => {
      authService.sendMagicLink.mockReturnValue(
        throwError(() => ({ status: 0 })),
      );
      component.sendCode();
      expect(component.codeState).toBe("failed");
      // "Send another code" tries again.
      authService.sendMagicLink.mockReturnValue(of(undefined));
      component.sendCode();
      expect(component.codeState).toBe("sent");
    });

    it("ignores the answer to a code request from an earlier opening", () => {
      const first = new Subject<void>();
      const second = new Subject<void>();
      authService.sendMagicLink
        .mockReturnValueOnce(first)
        .mockReturnValueOnce(second);
      component.sendCode();
      component.close();
      component.open();
      component.sendCode();
      // The first request fails while the second is still out.
      first.error({ status: 0 });
      expect(component.codeState).toBe("sending");
      second.next();
      expect(component.codeState).toBe("sent");
    });

    it("can go back to the password", () => {
      component.sendCode();
      component.code = "424242";
      component.usePassword();
      expect(component.proof).toBe("password");
      expect(component.code).toBe("");
    });
  });
});
