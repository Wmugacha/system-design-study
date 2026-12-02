// Template topic logic. Keep everything here free of DOM access so that it
// can be unit-tested with `npm test`.

/** Requests per second for a number of requests spread evenly over a day. */
export function perSecond(requestsPerDay) {
  return requestsPerDay / 86_400;
}
