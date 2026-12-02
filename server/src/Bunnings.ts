import { RateLimiter } from "effect/persistence"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import {
  CurrentLocation,
  FulfillmentInfo,
  FulfillmentInfoWithLocation,
  ItemLocations,
  PageData,
  PriceInfo,
  ProductInfo,
  ProductPriceInfo,
  SearchPageData,
  SessionToken,
  sites,
  StoresNotFound,
  StoresResponse,
  type Site,
} from "./domain/Bunnings.ts"
import {
  Cookies,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { NodeHttpClient } from "@effect/platform-node"
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { randomBytes, randomUUID } from "node:crypto"

interface Coordinates {
  readonly latitude: number
  readonly longitude: number
}

export class GuestTokenError extends Data.TaggedError("GuestTokenError") {}

export class BuildIdError extends Data.TaggedError("BuildIdError") {}

/**
 * Each call prices and stocks for the store of the request that made it.
 *
 * @effect-expect-leaking CurrentLocation
 */
export class Bunnings extends Context.Service<Bunnings>()("api/Bunnings", {
  make: Effect.gen(function* () {
    const defaultClient = yield* HttpClient.HttpClient

    // A search and its cards share the upstream site's request budget.
    const pageClient = HttpClient.withRateLimiter(defaultClient, {
      limiter: yield* RateLimiter.RateLimiter,
      key: (request) => new URL(request.url).origin,
      limit: 4,
      window: "1 second",
      algorithm: "token-bucket",
      times: 1,
      failsWith: "HttpClientError",
    })

    // Replays the site's hidden iframe OAuth implicit flow. The redirect chain
    // sets cookies on each hop, and the token arrives in the fragment of the
    // final redirect back to bunnings.co.nz.
    // Only the stores endpoint needs a token, and one guest token serves
    // every client until it expires.
    const fetchGuestToken = Effect.fn("Bunnings.guestToken")(function* () {
      let cookies = Cookies.empty
      let request = HttpClientRequest.get(
        "https://authorisation.api.bunnings.co.nz/connect/authorize",
        {
          urlParams: {
            response_type: "token",
            scope: "chk:exec cm:access ecom:access chk:pub vch:public bsk:pub",
            client_id: "budp_guest_user_nz",
            redirect_uri: "https://www.bunnings.co.nz/static/guest.html",
            nonce: randomBytes(9).toString("hex"),
            acr_values: `adtid:${randomUUID()}`,
          },
        },
      )
      for (let redirects = 0; redirects < 10; redirects++) {
        const response = yield* defaultClient.execute(
          HttpClientRequest.setHeader(
            request,
            "cookie",
            Cookies.toCookieHeader(cookies),
          ),
        )
        const location = response.headers.location
        if (!location) break
        const url = new URL(location, response.request.url)
        if (url.origin === "https://www.bunnings.co.nz") {
          return yield* SessionToken.fromFragment(url.hash.slice(1))
        }
        cookies = Cookies.merge(cookies, response.cookies)
        request = HttpClientRequest.get(url)
      }
      return yield* new GuestTokenError()
    })
    const guestToken = yield* Effect.cachedWithTTL(fetchGuestToken(), (exit) =>
      Exit.isSuccess(exit)
        ? DateTime.distance(
            DateTime.nowUnsafe(),
            DateTime.subtract(exit.value.expires, { hours: 1 }),
          )
        : Duration.zero,
    )

    const apiClient = Effect.fnUntraced(function* (
      headers: Record<string, string>,
    ) {
      const token = yield* guestToken
      return defaultClient.pipe(
        HttpClient.mapRequest(
          HttpClientRequest.prependUrl("https://api.prod.bunnings.com.au/v1"),
        ),
        HttpClient.mapRequest(HttpClientRequest.bearerToken(token.token)),
        HttpClient.mapRequest(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/plain, */*",
            clientid: "mHPVWnzuBkrW7rmt56XGwKkb5Gp9BJMk",
            ...headers,
            stream: "RETAIL",
            userid: "anonymous",
          }),
        ),
      )
    })

    // Next.js serves each page's data from a path that includes the id of the
    // current deploy, so it changes whenever Bunnings ships the site.
    const buildIds = new Map<string, string>()
    const buildId = Effect.fnUntraced(function* (site: Site, refresh: boolean) {
      const cached = buildIds.get(site.origin)
      if (cached && !refresh) return cached
      const html = yield* pageClient
        .get(site.origin)
        .pipe(Effect.flatMap((res) => res.text))
      const id = /"buildId":"([^"]+)"/.exec(html)?.[1]
      if (!id) return yield* new BuildIdError()
      buildIds.set(site.origin, id)
      return id
    })

    // The API endpoints for search and product details sit behind a
    // Cloudflare challenge. The website's own page data does not.
    const pageData = Effect.fnUntraced(function* (
      path: string,
      urlParams: Record<string, string>,
    ) {
      const location = yield* CurrentLocation
      const get = (id: string) =>
        pageClient.get(`${location.site.origin}/_next/data/${id}${path}.json`, {
          urlParams,
          headers: {
            cookie: `storeId=${location.code}; regionCode=${location.region}`,
          },
        })
      let res = yield* get(yield* buildId(location.site, false))
      if (res.status === 404) {
        res = yield* get(yield* buildId(location.site, true))
      }
      return yield* HttpClientResponse.filterStatusOk(res).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(PageData)),
      )
    })

    const search = Effect.fnUntraced(
      function* (options: {
        readonly query: string
        readonly offset: number
        readonly priceRange: Option.Option<readonly [number, number]>
        readonly ratingRange: Option.Option<readonly [number, number]>
      }) {
        const location = yield* CurrentLocation
        const page = yield* pageData("/search/products", {
          q: options.query,
          page: String(Math.floor(options.offset / searchPageSize) + 1),
          sort: "BoostOrder",
          ...Option.match(options.priceRange, {
            onNone: () => ({}),
            onSome: ([start, end]) => ({ price: `${start}-${end}` }),
          }),
          ...Option.match(options.ratingRange, {
            onNone: () => ({}),
            onSome: ([start, end]) => ({ rating: `${start}-${end}` }),
          }),
        })
        const data = yield* decodeSearchPage(page.query("coveo-search"))
        return data.toResponse(location.site)
      },
      (effect, options) =>
        Effect.withSpan(effect, "Bunnings.search", {
          attributes: { ...options },
        }),
    )

    // Product pages redirect unless the url has the product's slug.
    const slugs = new Map<string, string>()
    const productPage = Effect.fn("Bunnings.productPage")(function* (
      id: string,
    ) {
      const page = yield* pageData("/productdetail", {
        pid: id,
        productName: slugs.get(id) ?? "",
      })
      const slug = page.redirect && /^\/(.+)_p[^/]+$/.exec(page.redirect)?.[1]
      if (!slug) return page
      slugs.set(id, slug)
      return yield* pageData("/productdetail", { pid: id, productName: slug })
    })

    const productInfoWithPrice = Effect.fn("Bunnings.productInfoWithPrice")(
      function* (id: string) {
        const location = yield* CurrentLocation
        const page = yield* productPage(id)
        return new ProductPriceInfo({
          info: yield* decodeProductInfo(page.query("retail-product")),
          price: yield* decodePriceInfo(page.query("product-retail-price")),
          website: location.website,
        })
      },
    )

    const fulfillment = Effect.fn("Bunnings.fulfillment")(function* (
      id: string,
    ) {
      const location = yield* CurrentLocation
      if (location._tag === "Unset") {
        return Option.none()
      }
      const page = yield* productPage(id)
      const info = yield* Effect.option(
        decodeFulfillmentInfo(page.query("product-fulfilment")),
      )
      const locations = yield* Effect.option(
        decodeItemLocations(page.query("product-aisle-item-location")),
      )
      return Option.map(
        info,
        (fulfillment) =>
          new FulfillmentInfoWithLocation({
            fulfillment,
            location: Option.flatMap(locations, (_) =>
              Arr.head(_.flatMap((_) => _.inStoreLocations)),
            ),
          }),
      )
    })

    const storesPage = Effect.fn("Bunnings.stores")(function* (options: {
      readonly site: Site
      readonly near?: Coordinates
      readonly page: number
    }) {
      const client = yield* apiClient({
        country: options.site.website,
        currency: options.site.currency,
        locale: options.site.locale,
      })
      return yield* client
        .get("/stores", {
          // Without coordinates the endpoint lists every store in the country.
          urlParams: options.near
            ? {
                fields: "FULL",
                latitude: options.near.latitude,
                longitude: options.near.longitude,
                pageSize: 7,
                radius: 100000,
                currentPage: options.page,
              }
            : { fields: "FULL", pageSize: 500, currentPage: options.page },
        })
        .pipe(
          Effect.flatMap(
            HttpClientResponse.schemaBodyJson(
              Schema.Union([StoresResponse, StoresNotFound]),
            ),
          ),
          Effect.map((result) =>
            "data" in result
              ? result.data
              : { stores: [], pagination: { totalPages: 0 } },
          ),
        )
    })

    const storesForSite = (options: {
      readonly site: Site
      readonly near?: Coordinates
    }) =>
      Stream.paginate(
        0,
        Effect.fnUntraced(function* (page) {
          const result = yield* storesPage({
            ...options,
            page,
          })
          return [
            result.stores,
            Option.some(page + 1).pipe(
              Option.filter((page) => page < result.pagination.totalPages),
            ),
          ] as const
        }),
      )

    // Each request only returns stores from one country, so try each site in
    // turn. The search radius is far smaller than the distance between them.
    const stores = (near: Coordinates) =>
      Stream.fromIterable(sites).pipe(
        Stream.flatMap((site) => storesForSite({ site, near })),
        Stream.withSpan("Bunnings.stores"),
      )

    // For picking a store by hand when the browser can't provide a location.
    const allStores = Stream.fromIterable(sites).pipe(
      Stream.flatMap((site) => storesForSite({ site })),
      Stream.withSpan("Bunnings.allStores"),
    )

    return {
      search,
      productInfoWithPrice,
      stores,
      allStores,
      fulfillment,
    } as const
  }),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide([
      NodeHttpClient.layerUndici,
      RateLimiter.layer.pipe(Layer.provide(RateLimiter.layerStoreMemory)),
    ]),
  )
}

const searchPageSize = 36

const decodeSearchPage = Schema.decodeUnknownEffect(SearchPageData)
const decodeProductInfo = Schema.decodeUnknownEffect(ProductInfo)
const decodePriceInfo = Schema.decodeUnknownEffect(PriceInfo)
const decodeFulfillmentInfo = Schema.decodeUnknownEffect(FulfillmentInfo)
const decodeItemLocations = Schema.decodeUnknownEffect(
  Schema.Array(ItemLocations),
)
