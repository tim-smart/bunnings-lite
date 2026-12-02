import { LocationMiddleware } from "./Location.ts"
import {
  FulfillmentInfoWithLocation,
  ProductPriceInfo,
  SearchResponseData,
  Store,
} from "./Bunnings.ts"
import { ProductReview, ReviewStats } from "./Bazaar.ts"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as Rpc from "effect/rpc/Rpc"
import * as Schema from "effect/Schema"

export class PageDataError extends Schema.TaggedError<PageDataError>()(
  "PageDataError",
  {},
) {}

export class Rpcs extends RpcGroup.make(
  Rpc.make("search", {
    payload: {
      query: Schema.String,
      offset: Schema.Number,
      priceRange: Schema.Option(Schema.Tuple([Schema.Number, Schema.Number])),
      ratingRange: Schema.Option(Schema.Tuple([Schema.Number, Schema.Number])),
    },
    success: SearchResponseData,
    error: PageDataError,
  }),
  Rpc.make("productInfo", {
    payload: {
      id: Schema.String,
    },
    success: ProductPriceInfo,
  }),
  Rpc.make("productReviewStats", {
    payload: {
      id: Schema.String,
    },
    success: Schema.Option(ReviewStats),
  }),
  Rpc.make("productReviews", {
    payload: {
      id: Schema.String,
    },
    stream: true,
    success: ProductReview,
  }),
  Rpc.make("fulfillment", {
    payload: {
      id: Schema.String,
    },
    success: Schema.Option(FulfillmentInfoWithLocation),
    error: PageDataError,
  }),
  Rpc.make("stores", {
    payload: {
      latitude: Schema.Number,
      longitude: Schema.Number,
    },
    stream: true,
    success: Store,
  }),
  Rpc.make("allStores", {
    stream: true,
    success: Store,
  }),
).middleware(LocationMiddleware) {}
