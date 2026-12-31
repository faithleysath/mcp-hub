export function redact(text: string, issued: ReadonlySet<string>) {
  for (const value of issued)
    if (value) text = text.replaceAll(value, "[REDACTED_CREDENTIAL]");
  return text;
}
