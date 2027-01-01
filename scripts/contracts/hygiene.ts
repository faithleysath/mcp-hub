export function unsafe(s: string) {
  return (
    /cookie|authorization|bearer\s|token|password|secret|session[_-]?id|music_[au]\b|csrf|api[_-]?key|private[_ -]?key|[\w.+-]+@[\w.-]+\.|\b1[3-9]\d{9}\b|\beyJ[\w-]+\.[\w-]+\.|[A-Za-z0-9+/=_-]{80,}/i.test(
      s,
    ) || /https?:\/\/(?!cdn\.example\.invalid\/\d+(?:["\s]|$))/i.test(s)
  );
}
