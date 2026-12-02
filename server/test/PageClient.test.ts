import { assert, it } from "@effect/vitest"
import { Clock, Effect, Fiber } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { RateLimiter } from "effect/persistence"
import { TestClock } from "effect/testing"
import { makePageClient } from "../src/PageClient.ts"

it.effect(
  "paces the retry and waiting stock lookups after Retry-After expires",
  () =>
    Effect.gen(function* () {
      const sent: number[] = []
      const transport = HttpClient.make((request) =>
        Effect.gen(function* () {
          sent.push(yield* Clock.currentTimeMillis)
          const response =
            sent.length === 1
              ? new Response(null, {
                  status: 429,
                  headers: { "Retry-After": "2" },
                })
              : new Response(null)
          return HttpClientResponse.fromWeb(request, response)
        }),
      )
      const client = makePageClient(transport, yield* RateLimiter.make)
      const search = yield* Effect.forkChild(
        client.get("https://shop.test/search"),
      )
      yield* TestClock.adjust(100)
      const stock = yield* Effect.forkChild(
        Effect.all(
          Array.from({ length: 8 }, (_, i) =>
            client.get(`https://shop.test/stock/${i}`),
          ),
          { concurrency: "unbounded" },
        ),
      )
      yield* TestClock.adjust(4000)
      yield* Fiber.join(search)
      yield* Fiber.join(stock)
      assert.lengthOf(sent, 10)
      for (const [i, time] of sent.slice(1).entries()) {
        // Four tokens at expiry, then one more every 250 ms.
        assert.isAtLeast(time, sent[0] + 2000 + Math.max(0, i - 3) * 250)
      }
    }).pipe(Effect.provide(RateLimiter.layerStoreMemory)),
)
