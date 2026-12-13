import { Component, Input } from "@angular/core";
import { AuthenticationService } from "../../../services/authentification-service";
import { UserService } from "../../../services/user-service";

type State = "idle" | "deleting" | "done";
type Proof = "password" | "code";
type CodeState = "unsent" | "sending" | "sent";

const ERRORS: Record<string, string> = {
  confirmation_mismatch: $localize`:deleteAccount.errorEmail:That is not the email address of this account.`,
  invalid_credentials: $localize`:deleteAccount.errorPassword:That password is not right. Nothing was deleted.`,
  invalid_or_expired_code: $localize`:deleteAccount.errorCode:That code is wrong or has expired. Send a new one and try again. Nothing was deleted.`,
  reauth_unavailable: $localize`:deleteAccount.errorNoSignIn:This account has no sign-in we can check here. Send us feedback from the menu and we will delete it for you.`,
};
const ERROR_FALLBACK = $localize`:deleteAccount.errorOther:Something went wrong. Please try again.`;

/**
 * The "Delete account" confirmation.
 *
 * Deleting is immediate and cannot be reversed by anyone, so the dialog is
 * deliberately slow to get through: it says in plain words what goes and what
 * stays, makes the person type their email address, and asks for proof that
 * they are the owner right now — the password, or a code mailed to the
 * account for people who never set one. The server checks all of it again;
 * nothing here is the safeguard, only the explanation.
 */
@Component({
  selector: "app-dialog-delete-account",
  templateUrl: "./dialog-delete-account.component.html",
  styleUrls: ["./dialog-delete-account.component.css"],
  standalone: false,
})
export class DialogDeleteAccountComponent {
  /** How many blueprints go with the account — the profile already knows. */
  @Input() blueprintCount = 0;

  visible = false;
  state: State = "idle";
  proof: Proof = "password";
  codeState: CodeState = "unsent";
  // Local auth mode has no mail to send a code with.
  codeAvailable = true;

  emailInput = "";
  password = "";
  code = "";
  error = "";

  constructor(
    private authService: AuthenticationService,
    private userService: UserService,
  ) {}

  open(): void {
    this.state = "idle";
    this.proof = "password";
    this.codeState = "unsent";
    this.emailInput = "";
    this.password = "";
    this.code = "";
    this.error = "";
    this.visible = true;
    this.authService.getAuthMode().subscribe({
      next: (mode) => (this.codeAvailable = mode.mode !== "local"),
      error: () => {},
    });
  }

  get accountEmail(): string {
    return this.authService.getUserDetails()?.email ?? "";
  }

  get emailMatches(): boolean {
    const typed = this.emailInput.trim().toLowerCase();
    return typed !== "" && typed === this.accountEmail.trim().toLowerCase();
  }

  get canDelete(): boolean {
    if (this.state !== "idle" || !this.emailMatches) return false;
    return this.proof === "password"
      ? this.password !== ""
      : this.code.trim() !== "";
  }

  usePassword(): void {
    this.proof = "password";
    this.code = "";
    this.error = "";
  }

  /** Switch to the mailed code and send one; also the "send another" link. */
  sendCode(): void {
    if (this.codeState === "sending") return;
    this.proof = "code";
    this.password = "";
    this.error = "";
    this.codeState = "sending";
    // The ordinary sign-in code: it proves the same thing, control of the
    // mailbox. It always "succeeds" (the endpoint never reveals whether an
    // address has an account), and here the address is the account's own.
    this.authService.sendMagicLink(this.accountEmail).subscribe({
      next: () => (this.codeState = "sent"),
      error: () => (this.codeState = "sent"),
    });
  }

  confirm(): void {
    if (!this.canDelete) return;
    this.state = "deleting";
    this.error = "";
    this.userService
      .deleteAccount({
        confirmEmail: this.emailInput.trim(),
        ...(this.proof === "password"
          ? { password: this.password }
          : { code: this.code.trim() }),
      })
      .subscribe({
        next: () => this.finished(),
        error: (err) => {
          // A retry after a response that got lost on the way back: the
          // account is already gone, which is what was asked for.
          if (err?.error?.error === "account_deleted") {
            this.finished();
            return;
          }
          this.state = "idle";
          this.error = ERRORS[err?.error?.error] ?? ERROR_FALLBACK;
        },
      });
  }

  private finished(): void {
    // The token is worthless now; drop it before anything else can use it.
    this.authService.logout();
    this.password = "";
    this.code = "";
    this.state = "done";
  }

  /** Closing the dialog after the deletion leaves the page with it. */
  onHide(): void {
    if (this.state === "done") this.leave();
  }

  close(): void {
    this.visible = false;
    this.onHide();
  }

  /**
   * A full page load, not a route change: every service that cached this
   * session (theme, content language, notifications) starts again from
   * nothing. Seam for tests — jsdom has no navigation.
   */
  protected leave(): void {
    window.location.assign("/");
  }
}
