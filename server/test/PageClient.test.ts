import { assert, it } from "@effect/vitest"
import { Clock, Effect, Fiber } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { RateLimiter } from "effect/persistence"
import { TestClock } from "effect/testing"
import { makePageClient } from "../src/PageClient.ts"

const rateLimitedOnce = (retryAfter: string) => {
  const sent: number[] = []
  const transport = HttpClient.make((request) =>
    Effect.gen(function* () {
      sent.push(yield* Clock.currentTimeMillis)
      const response =
        sent.length === 1
          ? new Response(null, {
              status: 429,
              headers: { "Retry-After": retryAfter },
            })
          : new Response(null)
      return HttpClientResponse.fromWeb(request, response)
    }),
  )
  return { sent, transport }
}

it.effect(
  "paces the retry and waiting stock lookups after Retry-After expires",
  () =>
    Effect.gen(function* () {
      const { sent, transport } = rateLimitedOnce("2")
      const client = makePageClient(transport, yield* RateLimiter.make)
      const search = yield* Effect.forkChild(
        client.get("https://shop.test/search"),
      )
      yield* TestClock.adjust(100)
      const stock = yield* Effect.forkChild(
        Effect.all(
          Array.from({ length: 105 }, (_, i) =>
            client.get(`https://shop.test/stock/${i}`),
          ),
          { concurrency: "unbounded" },
        ),
      )
      yield* TestClock.adjust(10_000)
      yield* Fiber.join(search)
      yield* Fiber.join(stock)
      assert.lengthOf(sent, 107)
      for (const [i, time] of sent.slice(1).entries()) {
        // A full bucket of 100 at expiry, then one more every 400 ms.
        assert.isAtLeast(time, sent[0] + 2000 + Math.max(0, i - 99) * 400)
      }
    }).pipe(Effect.provide(RateLimiter.layerStoreMemory)),
)

it.effect("waits a second before retrying after Retry-After: 0", () =>
  Effect.gen(function* () {
    const { sent, transport } = rateLimitedOnce("0")
    const client = makePageClient(transport, yield* RateLimiter.make)
    const search = yield* Effect.forkChild(
      client.get("https://shop.test/search"),
    )
    yield* TestClock.adjust(2000)
    const response = yield* Fiber.join(search)
    assert.strictEqual(response.status, 200)
    assert.lengthOf(sent, 2)
    assert.isAtLeast(sent[1], sent[0] + 1000)
  }).pipe(Effect.provide(RateLimiter.layerStoreMemory)),
)
