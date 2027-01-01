type Interval = { offset_ms: number; duration_ms: number };
export function gaps(duration: number, spans: Interval[]) {
  const result: Interval[] = [];
  let end = 0;
  for (const span of [...spans].sort((a, b) => a.offset_ms - b.offset_ms)) {
    const start = Math.min(duration, span.offset_ms);
    if (start > end) result.push({ offset_ms: end, duration_ms: start - end });
    end = Math.max(end, span.offset_ms + span.duration_ms);
  }
  if (end < duration)
    result.push({ offset_ms: end, duration_ms: duration - end });
  return result;
}
