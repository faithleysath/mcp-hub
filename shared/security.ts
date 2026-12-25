export const consentCsp =
  "default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'";
export const publicCsp =
  "default-src 'self'; style-src 'self'; script-src 'self'; frame-src 'none'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; require-trusted-types-for 'script'";
export const pageHeaders = {
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
};
export const headers =
  "/*\n  Content-Security-Policy: " +
  publicCsp +
  "\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n" +
  Object.entries(pageHeaders)
    .map(([name, value]) => `  ${name}: ${value}\n`)
    .join("") +
  ["/", "/servers", "/servers/*", "/account", "/404"]
    .map(
      (path) =>
        path +
        "\n  Cache-Control: public, no-transform, max-age=0, must-revalidate\n",
    )
    .join("") +
  "/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n";
