// Error codes → HTTP status + plain message (BACKEND_SCHEMA §4).
export const ERRORS = {
  VALIDATION: [400, 'Some details look wrong. Please check the highlighted fields.'],
  INVALID_TRAIN_NO: [400, 'Train numbers have 5 digits.'],
  INVALID_PNR: [400, 'A PNR has 10 digits.'],
  UNAUTHORIZED: [401, 'This link can only view the trip.'],
  NOT_FOUND: [404, "This page doesn't exist."],
  TRAIN_NOT_FOUND: [404, "We couldn't find that train."],
  TRIP_NOT_FOUND: [404, 'This trip has ended or was deleted.'],
  PNR_NOT_FOUND: [404, "We couldn't find that PNR."],
  LIMIT_REACHED: [409, "You've reached the limit for this trip."],
  EMAIL_NOT_ALLOWED: [422, "We can't email that address yet. Phone alerts work for everyone."],
  SAME_TRAIN: [422, 'Both trains are the same.'],
  NOT_RUNNING_ON_DATE: [422, "This train doesn't run from that station on that date."],
  NO_CONNECTION_POINT: [422, "These trains don't meet at the same station or city."],
  IMPOSSIBLE_ON_SCHEDULE: [422, 'Train 2 leaves before train 1 arrives, even on time.'],
  RATE_LIMITED: [429, 'Too many tries. Wait a while, then try again.'],
  UPSTREAM_UNAVAILABLE: [503, "We can't reach train data right now. Try again in a minute."],
  CAPACITY_REACHED: [503, "We're watching the maximum number of trips right now."],
  INTERNAL: [500, 'Something went wrong on our side. Please try again.'],
} as const satisfies Record<string, readonly [number, string]>;

export type ErrorCode = keyof typeof ERRORS;

export class ApiError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message?: string,
    public readonly hint?: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message ?? ERRORS[code][1]);
  }
  get status(): number {
    return ERRORS[this.code][0];
  }
}
