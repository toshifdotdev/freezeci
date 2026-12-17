export type Gate = {
  session: string;
  signal: AbortSignal;
  valid: () => boolean;
  followWrite?: (head: () => string) => () => void;
};
export class Refusal extends Error {
  readonly status: 401 | 404 | 409 | 422 | 429 | 503;
  constructor(status: Refusal['status']) {
    super('Local decision unavailable');
    this.status = status;
  }
}
