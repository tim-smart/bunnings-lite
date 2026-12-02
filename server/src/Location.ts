import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { CurrentLocation } from "./domain/Bunnings.ts"
import {
  decodeLocation,
  locationHeader,
  LocationMiddleware,
} from "./domain/Location.ts"

export const LocationLayer = Layer.succeed(
  LocationMiddleware,
  LocationMiddleware.of((effect, { headers }) =>
    Effect.provideService(
      effect,
      CurrentLocation,
      decodeLocation(headers[locationHeader]),
    ),
  ),
)
