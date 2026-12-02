import { Context, Effect, Layer, Option, Schema } from "effect"
import { KeyValueStore } from "effect/persistence"
import { RpcClient, RpcMiddleware } from "effect/rpc"
import { SessionLocation } from "../../../server/src/domain/Bunnings.ts"
import {
  LocationJson,
  locationHeader,
  LocationMiddleware,
} from "../../../server/src/domain/Location.ts"
import { Rpcs } from "../../../server/src/domain/Rpc.ts"

/** Where this device keeps the store it shops at. */
export const locationStore = (store: KeyValueStore.KeyValueStore) => {
  const schemaStore = KeyValueStore.toSchemaStore(
    store,
    Schema.Option(SessionLocation),
  )
  return {
    // A value that no longer decodes is the same as no store chosen
    get: schemaStore.get("currentLocation").pipe(
      Effect.map(Option.flatten),
      Effect.orElseSucceed(() => Option.none<SessionLocation>()),
    ),
    set: (location: SessionLocation) =>
      Effect.orDie(schemaStore.set("currentLocation", Option.some(location))),
  }
}

const encodeLocation = Schema.encodeSync(LocationJson)

// The server keeps no state: every call carries the chosen store.
const LocationLayer = RpcMiddleware.layerClient(
  LocationMiddleware,
  Effect.gen(function* () {
    const store = locationStore(yield* KeyValueStore.KeyValueStore)
    return ({ request, next }) =>
      Effect.flatMap(store.get, (location) =>
        next(
          Option.match(location, {
            onNone: () => request,
            onSome: (location) => ({
              ...request,
              headers: {
                ...request.headers,
                [locationHeader]: encodeLocation(location),
              },
            }),
          }),
        ),
      )
  }),
)

/**
 * The RPC client for the Bunnings Lite server. The entry module provides the
 * transport (`RpcClient.Protocol`) and the key value store.
 */
export class BunningsClient extends Context.Service<BunningsClient>()(
  "rpc/BunningsClient",
  { make: RpcClient.make(Rpcs) },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(LocationLayer),
  )
}
