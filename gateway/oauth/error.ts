import { errors } from "#auth-error";
import { consentCsp, pageHeaders } from "../../shared/security";

export function authError(status: number) {
  return new Response(
    status === 429 || status >= 500 ? errors.unavailable : errors.invalid,
    {
      status,
      headers: {
        ...pageHeaders,
        "Content-Type": "text/html;charset=utf-8",
        "Cache-Control": "private, no-store, no-transform",
        "Content-Security-Policy": consentCsp,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
