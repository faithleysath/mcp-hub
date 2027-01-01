export function redact(text: string, issued: ReadonlySet<string>) {
  for (const value of issued)
    if (value) text = text.replaceAll(value, "[REDACTED_CREDENTIAL]");
  return text;
}

export function safeDiagnostic(raw: string) {
  const text = raw
    .slice(0, 512)
    .normalize("NFKC")
    .replace(/[\p{Cf}\p{Cc}]/gu, " ")
    .trim();
  if (
    /(?:secret|private|cookie|bearer|authorization|credential|token|password|sessionid|MUSIC_[UA]|__csrf|csrf|(?:^|\b)(?:sk-|gh[pousr]_|github_pat_|eyJ)|(?:^|\s)(?:Basic|Digest)\s|api[-_ ]?key|signature|签名|凭证|密码|令牌|密钥|口令|https?:\/\/|\/Users\/|node_modules|[\w-]{32,}|(?:key|auth|session|passwd|pwd|sig|sid|jwt)[\w.-]*["']?\s*[:=]\s*\S)/i.test(
      text,
    )
  )
    return "";
  return text.slice(0, 240);
}
