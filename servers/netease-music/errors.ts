export class MusicError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
