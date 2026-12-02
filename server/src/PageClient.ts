import { HttpClient } from "effect/http"
import type { HttpClientRequest } from "effect/http"
import type { RateLimiter } from "effect/persistence"

const origin = (request: HttpClientRequest.HttpClientRequest) =>
  new URL(request.url).origin

export const makePageClient = (
  client: HttpClient.HttpClient,
  limiter: RateLimiter.RateLimiter,
) => {
  const budget = {
    limiter,
    limit: 4,
    window: "1 second",
    algorithm: "token-bucket",
    failsWith: "HttpClientError",
  } as const
  return client.pipe(
    // The outer limiter waits for Retry-After. Charge this separate bucket
    // at dispatch so waiters and the retry cannot spend pre-cooldown tokens.
    HttpClient.withRateLimiter({
      ...budget,
      key: (request) => `dispatch:${origin(request)}`,
      disableResponseInspection: true,
      times: 0,
    }),
    HttpClient.withRateLimiter({ ...budget, key: origin, times: 1 }),
  )
}
