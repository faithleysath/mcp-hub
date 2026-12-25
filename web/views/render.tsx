import { renderDocument, type SafeHtml } from "#jsx/jsx-runtime";
import { entries, title, type AssetUrl, type Tool } from "../content/portal";
import { Header, Footer } from "./shell";
import { Document } from "./document";
import { Home } from "./pages/home";
import { Servers } from "./pages/servers";
import { Account } from "./pages/account";
import { NotFound } from "./pages/not-found";
import { Detail } from "./pages/detail";
import { AuthError } from "./pages/error";
import { Consent } from "./pages/consent";
export function renderErrorPages(url: AssetUrl) {
  return {
    invalid: renderDocument(<AuthError url={url} unavailable={false} />),
    unavailable: renderDocument(<AuthError url={url} unavailable />),
  };
}
export function renderConsentPage(url: AssetUrl) {
  return renderDocument(<Consent url={url} />);
}
export function renderSitePages(discovery: Tool[], url: AssetUrl) {
  const files: Record<string, string> = {};
  function page(path: string, name: string, main: SafeHtml, active = path) {
    const space = path === "account";
    files[path + ".html"] = renderDocument(
      <Document
        url={url}
        title={name + " · isok MCP Hub"}
        bodyClass={space ? "space" : undefined}
      >
        <Header active={active} url={url} />
        <main id={space ? "space" : undefined}>{main}</main>
        <Footer />
      </Document>,
    );
  }
  page("index", "接线花园", <Home url={url} />);
  const groups = entries.map((entry) => {
    const tools = discovery.filter((t) => t.service === entry.slug);
    if (tools.length !== entry.tools.length)
      throw Error(entry.slug + " 工具目录不完整");
    page(
      "servers/" + entry.slug,
      title(entry),
      <Detail entry={entry} tools={tools} url={url} />,
      "servers",
    );
    return { entry, tools };
  });
  page(
    "servers/index",
    "服务目录",
    <Servers groups={groups} url={url} />,
    "servers",
  );
  page("account", "我的空间", <Account />);
  page("404", "404", <NotFound />);
  return files;
}
