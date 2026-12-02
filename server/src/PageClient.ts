import { Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import type { HttpClientRequest } from "effect/http"
import type { RateLimiter } from "effect/persistence"

const origin = (request: HttpClientRequest.HttpClientRequest) =>
  new URL(request.url).origin

// Bunnings answers a 429 with `Retry-After: 0`, which would retry at once and
// fail again. One second lets its bucket refill a few requests.
const minimumRetryAfter = HttpClient.transformResponse(
  Effect.map((response: HttpClientResponse.HttpClientResponse) =>
    response.status === 429 && response.headers["retry-after"] === "0"
      ? HttpClientResponse.fromWeb(
          response.request,
          new Response(null, {
            status: 429,
            headers: {
              ...Object.fromEntries(Object.entries(response.headers)),
              "retry-after": "1",
            },
          }),
        )
      : response,
  ),
)

export const makePageClient = (
  client: HttpClient.HttpClient,
  limiter: RateLimiter.RateLimiter,
) => {
  // Measured against the site: a burst of about 115 requests, refilling at
  // about 2.9 a second, shared by every request from this server.
  const budget = {
    limiter,
    limit: 100,
    window: "40 seconds",
    algorithm: "token-bucket",
    failsWith: "HttpClientError",
  } as const
  return client.pipe(
    minimumRetryAfter,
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
