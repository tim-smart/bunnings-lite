import { Context, Effect, Layer, Option, Stream } from "effect"
import { KeyValueStore } from "effect/persistence"
import { SessionLocation } from "../../../server/src/domain/Bunnings.ts"
import { ApiError } from "../domain/ApiError.ts"
import { BunningsClient, locationStore } from "./BunningsClient.ts"

const toApiError = (error: {
  readonly _tag: string
  readonly message?: string
}) =>
  new ApiError({
    message: error.message ?? "The request to Bunnings Lite failed.",
  })

type Client = BunningsClient["Service"]

/**
 * This device's link to the server, which prices and stocks everything for
 * the chosen store. Every call carries the store saved when it starts.
 */
export class Session extends Context.Service<
  Session,
  {
    /** The store this device shops at, if one was chosen. */
    readonly location: Effect.Effect<Option.Option<SessionLocation>>
    /** Saves the store the calls after it are made for. */
    readonly setLocation: (location: SessionLocation) => Effect.Effect<void>
    /** Runs a call. */
    readonly use: <A, E extends { readonly _tag: string }>(
      f: (client: Client) => Effect.Effect<A, E>,
    ) => Effect.Effect<A, ApiError>
    /** Runs a streaming call. */
    readonly stream: <A, E extends { readonly _tag: string }>(
      f: (client: Client) => Stream.Stream<A, E>,
    ) => Stream.Stream<A, ApiError>
  }
>()("rpc/Session") {
  static readonly layer = Layer.effect(
    Session,
    Effect.gen(function* () {
      const client = yield* BunningsClient
      const store = locationStore(yield* KeyValueStore.KeyValueStore)
      return {
        location: store.get,
        setLocation: store.set,
        // The server sends handler defects in a request-scoped Exit. Queries
        // need a typed failure to render their error state.
        use: (f) =>
          f(client).pipe(
            Effect.mapError(toApiError),
            Effect.catchDefect(() =>
              Effect.fail(
                new ApiError({
                  message: "The request to Bunnings Lite failed.",
                }),
              ),
            ),
          ),
        stream: (f) => Stream.mapError(f(client), toApiError),
      }
    }),
  ).pipe(Layer.provide(BunningsClient.layer))
}
