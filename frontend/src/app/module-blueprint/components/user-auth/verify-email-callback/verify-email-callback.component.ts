import { Component, OnInit } from "@angular/core";
import { ActivatedRoute, Router } from "@angular/router";
import { AuthenticationService } from "../../../services/authentification-service";

@Component({
  selector: "app-verify-email-callback",
  templateUrl: "./verify-email-callback.component.html",
  styleUrls: ["./verify-email-callback.component.css"],
  standalone: false,
})
export class VerifyEmailCallbackComponent implements OnInit {
  code = "";
  userId = "";
  loading = false;
  errorMessage = "";
  // Arrived from the login page: the account exists and the code was sent
  // at sign-up, possibly long ago.
  fromLogin = false;
  resending = false;
  resendMessage = "";

  constructor(
    private authService: AuthenticationService,
    private route: ActivatedRoute,
    private router: Router,
  ) {}

  ngOnInit() {
    this.userId = this.route.snapshot.queryParams["userId"] ?? "";
    this.fromLogin = this.route.snapshot.queryParams["from"] === "login";
  }

  resend() {
    if (!this.userId || this.resending) return;
    this.resending = true;
    this.resendMessage = "";
    this.errorMessage = "";

    this.authService.resendVerification(this.userId).subscribe({
      // The server answers the same whether or not a code went out (it does
      // not say whether the id is an account), so neither does this.
      next: () => {
        this.resending = false;
        this.resendMessage =
          "If this address still needs verifying, a new code is on its way. It can take a minute to arrive; check your spam folder too.";
      },
      error: () => {
        this.resending = false;
        this.errorMessage =
          "We could not send a new code right now. Please try again in a few minutes.";
      },
    });
  }

  submit() {
    if (!this.code || !this.userId) return;
    this.loading = true;
    this.errorMessage = "";
    this.resendMessage = "";

    this.authService.verifyEmail(this.code, this.userId).subscribe({
      next: (res) => {
        this.authService.saveToken(res.token);
        this.router.navigateByUrl(this.authService.consumeReturnTo());
      },
      error: () => {
        this.loading = false;
        this.errorMessage =
          "That code is wrong or has expired. Check it, or send a new code below.";
      },
    });
  }
}
