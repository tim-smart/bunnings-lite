import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as RpcMiddleware from "effect/rpc/RpcMiddleware"
import {
  CurrentLocation,
  SessionLocation,
  SessionUnsetLocation,
} from "./Bunnings.ts"

/** The header the client sends its chosen store in. */
export const locationHeader = "store-location"

export const LocationJson = Schema.fromJsonString(SessionLocation)

// A missing or stale header gets the default store, as before a store is
// chosen.
export const decodeLocation = (
  header: string | undefined,
): SessionLocation | SessionUnsetLocation =>
  Option.getOrElse(
    Schema.decodeUnknownOption(LocationJson)(header),
    () => SessionUnsetLocation.default,
  )

export class LocationMiddleware extends RpcMiddleware.Service<
  LocationMiddleware,
  {
    provides: CurrentLocation
  }
>()("app/Location/LocationMiddleware", {
  requiredForClient: true,
}) {}
