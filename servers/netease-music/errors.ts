export class MusicError extends Error {
  constructor(
    readonly code: string,
    readonly upstreamCode?: number,
  ) {
    super(code);
  }
}
