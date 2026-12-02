import { RpcServer, RpcSerialization } from "effect/rpc"
import { PageDataError, Rpcs } from "./domain/Rpc.ts"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { LocationLayer } from "./Location.ts"
import { NodeHttpServer } from "@effect/platform-node"
import { createServer } from "node:http"
import { Bunnings } from "./Bunnings.ts"
import { Bazaar } from "./Bazaar.ts"
import * as HttpRouter from "effect/http/HttpRouter"

const Handlers = Rpcs.toLayer(
  Effect.gen(function* () {
    const bunnings = yield* Bunnings
    const bazaar = yield* Bazaar
    return Rpcs.of({
      search: (request) =>
        bunnings
          .search(request)
          .pipe(Effect.mapError(() => new PageDataError())),
      productInfo: ({ id }) =>
        bunnings.productInfoWithPrice(id).pipe(Effect.orDie),
      productReviews: ({ id }) => bazaar.reviews(id).pipe(Stream.orDie),
      productReviewStats: ({ id }) => bazaar.overview(id).pipe(Effect.orDie),
      fulfillment: ({ id }) =>
        bunnings
          .fulfillment(id)
          .pipe(Effect.mapError(() => new PageDataError())),
      stores: (req) => bunnings.stores(req).pipe(Stream.orDie),
      allStores: () => bunnings.allStores.pipe(Stream.orDie),
    })
  }),
).pipe(Layer.provide([Bunnings.layer, Bazaar.layer]))

const RpcRoute = RpcServer.layerHttp({
  group: Rpcs,
  path: "/rpc",
}).pipe(
  Layer.provide(Handlers),
  Layer.provide(LocationLayer),
  Layer.provide(RpcSerialization.layerJson),
  Layer.provide(HttpRouter.cors()),
)

export const HttpLayer = HttpRouter.serve(RpcRoute).pipe(
  Layer.provide(
    NodeHttpServer.layer(createServer, {
      port: 3000,
      disablePreemptiveShutdown: true,
    }),
  ),
)
