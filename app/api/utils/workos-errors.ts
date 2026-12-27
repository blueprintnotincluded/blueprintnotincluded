/**
 * Reading the errors the WorkOS SDK throws.
 *
 * The SDK (`handleHttpError`) picks the exception class from the HTTP status
 * and the body's shape, and the classes do not agree on where the body's
 * `code` ends up:
 *
 *   - 400 with `code` and `errors`: `BadRequestException`, `code` and `errors`
 *     on the exception. A rejected password arrives this way.
 *   - 422: `UnprocessableEntityException`, `code` on the exception; `errors`
 *     is dropped, its codes folded into `message`.
 *   - a body with `error` / `error_description`: `OauthException`.
 *   - anything else: `GenericServerException`, the whole body in `rawData`.
 *     `email_verification_required` arrives this way.
 */

const GENERIC_PASSWORD_MESSAGE =
  'Password does not meet the requirements. Please try a different password.';

/** The body's `code` (or OAuth `error`), wherever the SDK put it. */
export function workosErrorCode(err: any): string | undefined {
  const code = err?.code ?? err?.rawData?.code ?? err?.error;
  return typeof code === 'string' ? code : undefined;
}

/**
 * One line for the log: which exception, status, code and WorkOS request id.
 * Never the message: WorkOS writes the email address into some of them
 * ("One-time code for '<address>' has expired").
 */
export function describeWorkosError(err: any): string {
  const parts = [typeof err?.name === 'string' ? err.name : 'Error'];
  if (err?.status != null) parts.push(`status=${err.status}`);
  const code = workosErrorCode(err);
  if (code) parts.push(`code=${code}`);
  const reasons = passwordReasonCodes(err);
  if (reasons.length) parts.push(`reasons=${reasons.join(',')}`);
  if (err?.requestID) parts.push(`request=${err.requestID}`);
  return parts.join(' ');
}

function passwordReasonCodes(err: any): string[] {
  if (Array.isArray(err?.errors)) {
    return err.errors
      .map((e: any) => e?.code)
      .filter((c: unknown): c is string => typeof c === 'string');
  }
  // A 422 keeps no `errors`: the SDK writes their codes into the message, one
  // to a line after a fixed first line. Only that shape is read, and only
  // tokens that look like codes, so nothing WorkOS wrote itself gets through.
  if (
    err?.status === 422 &&
    typeof err?.message === 'string' &&
    err.message.startsWith('The following requirement')
  ) {
    return err.message
      .split('\n')
      .slice(1)
      .map((line: string) => line.trim())
      .filter((line: string) => /^[a-z0-9_]+$/.test(line));
  }
  return [];
}

/**
 * The sentence to show someone whose password WorkOS refused, or null when
 * the error is not a password refusal.
 *
 * WorkOS owns the policy (minimum length, breached passwords, strength), so
 * the reasons are read from its answer and not checked here. It reports every
 * reason that applies and so does the sentence: naming only the first sends
 * people back for each of the others in turn.
 */
export function passwordPolicyMessage(err: any): string | null {
  const code = workosErrorCode(err);
  const items: any[] = Array.isArray(err?.errors) ? err.errors : [];
  const isPolicy =
    code === 'password_strength_error' ||
    code === 'password_reset_error' ||
    items.some(e => typeof e?.code === 'string' && e.code.startsWith('password_'));
  if (!isPolicy) return null;

  const reasons: string[] = [];
  for (const item of items) {
    let reason: string | undefined;
    switch (item?.code) {
      case 'password_too_short':
        reason = Number.isFinite(item.minimum_length)
          ? `It needs at least ${item.minimum_length} characters.`
          : 'It is too short.';
        break;
      case 'password_pwned':
        reason = 'It has appeared in a data breach, so it is not safe to use.';
        break;
      case 'password_too_weak':
        reason =
          typeof item.warning === 'string' && item.warning.trim()
            ? `It is too easy to guess: ${lowerFirst(item.warning.trim())}`
            : 'It is too easy to guess.';
        break;
      default:
        if (typeof item?.message === 'string' && item.message.trim()) reason = item.message.trim();
    }
    if (!reason) continue;
    const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
    if (!reasons.includes(sentence)) reasons.push(sentence);
  }

  if (!reasons.length) return GENERIC_PASSWORD_MESSAGE;
  return `Please choose a different password. ${reasons.join(' ')}`;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * True when a failed WorkOS call says nothing about what the person typed:
 * WorkOS is down or throttling us, or the call never reached it (network,
 * missing configuration, a bug of ours). Every answer WorkOS gives about the
 * request itself is a 4xx with a status on the exception.
 */
export function isWorkosOutage(err: any): boolean {
  const status = err?.status;
  return typeof status !== 'number' || status >= 500 || status === 429;
}
