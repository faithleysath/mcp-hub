export const adminCsp =
  "default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
export const publicCsp =
  "default-src 'self'; style-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'";
export const headers =
  "/*\n  Content-Security-Policy: " +
  publicCsp +
  "\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n" +
  ["/", "/servers", "/servers/*", "/account", "/404"]
    .map(
      (path) =>
        path +
        "\n  Cache-Control: public, no-transform, max-age=0, must-revalidate\n",
    )
    .join("") +
  "/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n";
