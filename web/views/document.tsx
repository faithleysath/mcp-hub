import { displayFont, type AssetUrl } from "../content/portal";
import type { SafeHtml } from "#jsx/jsx-runtime";
export function Document({
  title,
  url,
  bodyClass,
  consent = false,
  scriptless = false,
  children,
}: {
  title: string;
  url: AssetUrl;
  bodyClass?: string | undefined;
  consent?: boolean;
  scriptless?: boolean;
  children: SafeHtml | SafeHtml[];
}) {
  return (
    <html lang="zh-CN">
      <head>
        <meta charset="utf-8" />
        <meta name="theme-color" content="#fbf9ef" />
        <meta
          name="viewport"
          content="width=device-width,initial-scale=1,viewport-fit=cover"
        />
        <title>{title}</title>
        <link rel="icon" href={url("/cat.svg")} />
        <link
          rel="preload"
          as="font"
          type="font/woff2"
          crossorigin=""
          href={url("/" + displayFont)}
        />
        {consent ? (
          <link
            rel="preload"
            as="font"
            type="font/woff2"
            crossorigin=""
            href={url("/files/ibm-plex-mono-latin-400-normal.woff2")}
          />
        ) : null}
        <link rel="stylesheet" href={url("/style.css")} />
        {scriptless ? null : (
          <script
            type="module"
            blocking={consent ? "render" : undefined}
            src={url(consent ? "/consent.js" : "/main.js")}
          ></script>
        )}
      </head>
      <body class={bodyClass}>{children}</body>
    </html>
  );
}
