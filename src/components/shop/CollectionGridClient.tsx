"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import FilterDrawer from "./FilterDrawer";
import QuickFilterChips from "./QuickFilterChips";
import { useFilters } from "../../context/FilterContext";
import SortDropdown from "./SortDropdown";
import ProductCard from "./ProductCard";
import Pagination from "./Pagination";
import type { Product } from "../../data/mockProducts";
import { PRICE_MAX, PRICE_MIN } from "../../context/FilterContext";
import { resolveCollectionHandle } from "@/lib/productFilters";
import { useUrlQueryParams } from "@/hooks/useUrlQueryParams";
import { cachedJson } from "@/lib/cachedFetch";
import {
  DEFAULT_CATALOG_SORT,
  DEFAULT_CATALOG_PAGE_SIZE,
  buildCatalogApiSearchParams,
  buildCatalogBrowserSearchParams,
  normalizeCatalogFilters,
  parseCatalogQueryState,
  type CatalogFiltersState,
  type CatalogSortValue,
} from "@/lib/catalogQueryParams";

type FilterFacets = {
  plantGenus: string[];
  careLevel: string[];
  potSize: string[];
  potMaterial: string[];
  priceRange: { min: number; max: number };
};

const DEFAULT_FACETS: FilterFacets = {
  plantGenus: [],
  careLevel: ["Beginner", "Advanced"],
  potSize: [],
  potMaterial: ["Plastic", "Ceramic"],
  priceRange: { min: PRICE_MIN, max: PRICE_MAX },
};

function mapProducts(items: any[]): Product[] {
  return (items || []).map((product: any) => ({
    ...product,
    price: String(product.price ?? "0.00"),
    compareAtPrice: product.compareAtPrice ?? null,
    image: product.image || "/assets/product-1.jpg",
    badge: product.badge || "",
    rating: typeof product.rating === "number" ? product.rating : undefined,
    reviewCount: typeof product.reviewCount === "number" ? product.reviewCount : 0,
  })) as Product[];
}

export default function CollectionGridClient({
  products,
  collectionHandle,
  baseCollections = [],
  requiredTag,
  productBasePath = "collections",
  enforcedPriceRange,
  resetFiltersOnMount: _resetFiltersOnMount = false,
  page = 1,
  totalPages = 1,
  pageSize = DEFAULT_CATALOG_PAGE_SIZE,
  defaultSort = DEFAULT_CATALOG_SORT,
}: {
  products: Product[];
  collectionHandle?: string;
  baseCollections?: string[];
  requiredTag?: string;
  productBasePath?: "collections" | "products";
  enforcedPriceRange?: {
    min?: number;
    max?: number;
  };
  resetFiltersOnMount?: boolean;
  page?: number;
  totalPages?: number;
  pageSize?: number;
  defaultSort?: CatalogSortValue;
}) {
  const [sort, setSort] = useState<CatalogSortValue>(defaultSort);
  const [displayProducts, setDisplayProducts] = useState<Product[]>(products);
  const [resolvedTotalPages, setResolvedTotalPages] = useState(Math.max(1, totalPages));
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [restoringInitialPages, setRestoringInitialPages] = useState(false);
  const [facets, setFacets] = useState<FilterFacets>(DEFAULT_FACETS);
  const [queryStateReady, setQueryStateReady] = useState(false);
  const loadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRequestIdRef = useRef(0);
  const appendNextPageRef = useRef(false);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const initialRestoreKeyRef = useRef<string | null>(null);
  const { filters, setFilters } = useFilters();
  const { searchParams, setQueryParams } = useUrlQueryParams();

  const baseCollectionsKey = useMemo(
    () => (Array.isArray(baseCollections) ? baseCollections.map((collection) => resolveCollectionHandle(collection)).filter(Boolean).join(",") : ""),
    [baseCollections]
  );
  const normalizedBaseCollections = useMemo(
    () => (baseCollectionsKey ? baseCollectionsKey.split(",") : []),
    [baseCollectionsKey]
  );
  const selectedCollectionsKey = useMemo(() => filters.collections.join(","), [filters.collections]);
  const scopedCollection = collectionHandle ? resolveCollectionHandle(collectionHandle) : "";
  const hideCollections = Boolean(scopedCollection);
  // showSkeleton = delayed skeleton: only true if loading persists past threshold.
  // This keeps instant renders flash-free (high perf) while still showing a
  // shimmer grid when filter/sort/page fetch is genuinely slow.
  const SKELETON_DELAY_MS = 350;
  const SKELETON_COUNT = 8;
  const [showSkeleton, setShowSkeleton] = useState(false);

  const normalizedEnforcedPriceRange = useMemo(() => {
    if (!enforcedPriceRange) return null;
    const rawMin = Number(enforcedPriceRange.min ?? PRICE_MIN);
    const rawMax = Number(enforcedPriceRange.max ?? PRICE_MAX);
    const safeMin = Number.isFinite(rawMin) ? Math.max(PRICE_MIN, rawMin) : PRICE_MIN;
    const safeMaxBase = Number.isFinite(rawMax) ? rawMax : PRICE_MAX;
    const safeMax = Math.max(safeMin, Math.min(PRICE_MAX, safeMaxBase));
    return { min: safeMin, max: safeMax };
  }, [enforcedPriceRange]);

  const normalizedProducts = useMemo(
    () =>
      normalizedEnforcedPriceRange
        ? products.filter((product) => {
            const priceValue = Number(product?.price ?? 0);
            return priceValue >= normalizedEnforcedPriceRange.min && priceValue <= normalizedEnforcedPriceRange.max;
          })
        : products,
    [products, normalizedEnforcedPriceRange]
  );

  const effectivePriceRangeBounds = useMemo(() => {
    const minBase = Math.max(PRICE_MIN, facets.priceRange.min);
    const maxBase = Math.min(PRICE_MAX, facets.priceRange.max);

    if (!normalizedEnforcedPriceRange) {
      return {
        min: minBase,
        max: Math.max(minBase, maxBase),
      };
    }

    const min = Math.max(minBase, normalizedEnforcedPriceRange.min);
    const max = Math.max(min, Math.min(maxBase, normalizedEnforcedPriceRange.max));
    return { min, max };
  }, [facets.priceRange.max, facets.priceRange.min, normalizedEnforcedPriceRange]);

  const parsedQueryState = useMemo(
    () =>
      parseCatalogQueryState(searchParams, {
        // NOTE: the fallback must always be 1, never the server-rendered `page`
        // prop. Filter/sort/chip changes strip `?page=` from the URL to reset to
        // page 1 — if the fallback were the stale server page (e.g. 2), the grid
        // would keep requesting page 2 of the filtered set and render empty.
        defaultPage: 1,
        defaultSort,
        defaultPriceRange: normalizedEnforcedPriceRange || { min: PRICE_MIN, max: PRICE_MAX },
      }),
    [defaultSort, normalizedEnforcedPriceRange, searchParams]
  );

  const currentPage = parsedQueryState.page;
  // Read back by `doSearch` when its response lands. Next.js commits the RSC
  // payload before the history write that updates `?page=`, so there is a window
  // where a fetch started from the stale page value is still in flight; this ref
  // lets that response recognise it is obsolete and drop out.
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const desiredFiltersFromQuery = useMemo(
    () =>
      normalizeCatalogFilters(parsedQueryState.filters, {
        scopedCollection,
        enforcedPriceRange: normalizedEnforcedPriceRange,
      }),
    [normalizedEnforcedPriceRange, parsedQueryState.filters, scopedCollection]
  );

  const serializableFilters = useMemo(
    () =>
      normalizeCatalogFilters(
        {
          ...filters,
          collections: hideCollections ? [] : filters.collections,
        },
        {
          enforcedPriceRange: effectivePriceRangeBounds,
        }
      ),
    [effectivePriceRangeBounds, filters, hideCollections]
  );

  const paginationQueryString = useMemo(
    () =>
      buildCatalogBrowserSearchParams({
        sort,
        filters: serializableFilters,
        page: currentPage,
        defaultSort,
        defaultPriceRange: effectivePriceRangeBounds,
      }).toString(),
    [currentPage, defaultSort, effectivePriceRangeBounds, serializableFilters, sort]
  );

  const syncUrlState = useCallback(
    (nextSort: CatalogSortValue, nextFilters: CatalogFiltersState, nextPage = 1) => {
      const nextParams = buildCatalogBrowserSearchParams({
        sort: nextSort,
        filters: normalizeCatalogFilters(
          {
            ...nextFilters,
            collections: hideCollections ? [] : nextFilters.collections,
          },
          { enforcedPriceRange: effectivePriceRangeBounds }
        ),
        page: nextPage,
        defaultSort,
        defaultPriceRange: effectivePriceRangeBounds,
      });

      setQueryParams({
        page: nextParams.get("page") || null,
        sort: nextParams.get("sort") || null,
        collection: nextParams.get("collection") || null,
        plantType: nextParams.get("plantType") || null,
        careLevel: nextParams.get("careLevel") || null,
        potSize: nextParams.get("potSize") || null,
        potMaterial: nextParams.get("potMaterial") || null,
        chips: nextParams.get("chips") || null,
        availability: nextParams.get("availability") || null,
        minPrice: nextParams.get("minPrice") || null,
        maxPrice: nextParams.get("maxPrice") || null,
      });
    },
    [defaultSort, effectivePriceRangeBounds, hideCollections, setQueryParams]
  );

  useEffect(() => {
    setDisplayProducts(normalizedProducts);
    setResolvedTotalPages(Math.max(1, totalPages));
  }, [normalizedProducts, totalPages]);

  useEffect(() => {
    return () => {
      if (loadingTimerRef.current) clearTimeout(loadingTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let active = true;

    const loadFacets = async () => {
      try {
        const params = new URLSearchParams();
        if (scopedCollection) {
          params.set("scope", "collection");
          params.set("collectionHandle", scopedCollection);
        } else {
          params.set("scope", "shop");
          if (filters.collections.length > 0) {
            params.set("collections", filters.collections.join(","));
          } else if (normalizedBaseCollections.length > 0) {
            params.set("collections", normalizedBaseCollections.join(","));
          }
        }
        if (requiredTag) {
          params.set("tag", requiredTag);
        }

        const json = await cachedJson<any>(`/api/filters?${params.toString()}`, {
          ttlMs: 5 * 60_000,
        });
        const nextFacets = json?.facets || {};
        const nextMin = Number(nextFacets?.priceRange?.min ?? PRICE_MIN);
        const nextMax = Number(nextFacets?.priceRange?.max ?? PRICE_MAX);
        const constrainedMin = normalizedEnforcedPriceRange
          ? Math.max(nextMin, normalizedEnforcedPriceRange.min)
          : nextMin;
        const constrainedMaxBase = normalizedEnforcedPriceRange
          ? Math.min(nextMax, normalizedEnforcedPriceRange.max)
          : nextMax;
        const constrainedMax = Math.max(constrainedMin, constrainedMaxBase);
        if (!active) return;

        setFacets({
          plantGenus: Array.isArray(nextFacets.plantGenus) ? nextFacets.plantGenus : [],
          careLevel: Array.isArray(nextFacets.careLevel) && nextFacets.careLevel.length > 0 ? nextFacets.careLevel : DEFAULT_FACETS.careLevel,
          potSize: Array.isArray(nextFacets.potSize) ? nextFacets.potSize : [],
          potMaterial: Array.isArray(nextFacets.potMaterial) && nextFacets.potMaterial.length > 0 ? nextFacets.potMaterial : DEFAULT_FACETS.potMaterial,
          priceRange: {
            min: constrainedMin,
            max: constrainedMax,
          },
        });
      } catch {
        if (!active) return;
        setFacets(DEFAULT_FACETS);
      }
    };

    loadFacets();
    return () => {
      active = false;
    };
  }, [baseCollectionsKey, normalizedBaseCollections, normalizedEnforcedPriceRange, requiredTag, scopedCollection, selectedCollectionsKey]);

  useEffect(() => {
    const min = effectivePriceRangeBounds.min;
    const max = effectivePriceRangeBounds.max;

    if (
      filters.priceRange.min >= min &&
      filters.priceRange.max <= max &&
      filters.priceRange.min <= filters.priceRange.max
    ) {
      return;
    }

    setFilters({
      ...filters,
      priceRange: {
        min,
        max,
      },
    });
  }, [effectivePriceRangeBounds.max, effectivePriceRangeBounds.min, filters, setFilters]);

  const queryStateKey = useMemo(
    () => JSON.stringify({ sort: parsedQueryState.sort, filters: desiredFiltersFromQuery }),
    [desiredFiltersFromQuery, parsedQueryState.sort]
  );

  // `searchParams` gets a fresh identity on every navigation, so
  // `desiredFiltersFromQuery` is rebuilt even when a page turn left the sort and
  // the filters untouched. Keying the sync on the serialized value lets those
  // renders bail out instead of pushing an equal-but-new filters object through
  // context and re-rendering the whole grid for nothing.
  const appliedQueryStateKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (appliedQueryStateKeyRef.current === queryStateKey) return;
    appliedQueryStateKeyRef.current = queryStateKey;

    setQueryStateReady(false);
    setSort(parsedQueryState.sort);
    setFilters(desiredFiltersFromQuery);
    setQueryStateReady(true);
  }, [desiredFiltersFromQuery, parsedQueryState.sort, queryStateKey, setFilters]);

  const doSearch = useCallback(async () => {
    const requestId = ++activeRequestIdRef.current;
    const requestedPage = currentPage;
    const appendPage = appendNextPageRef.current;
    appendNextPageRef.current = false;
    if (!appendPage) {
      setLoadingMore(false);
      setLoadMoreError(false);
    }
    if (loadingTimerRef.current) clearTimeout(loadingTimerRef.current);

    loadingTimerRef.current = setTimeout(() => {
      if (requestId === activeRequestIdRef.current) setLoading(true);
    }, 180);

    try {
      const params = buildCatalogApiSearchParams({
        sort,
        filters,
        page: currentPage,
        pageSize,
        scopedCollection,
        baseCollections: normalizedBaseCollections,
        requiredTag,
        enforcedPriceRange: normalizedEnforcedPriceRange,
      });

      const json = await cachedJson<any>(`/api/products?${params.toString()}`, {
        ttlMs: 60_000,
      });
      if (requestId !== activeRequestIdRef.current) return;
      // App Router commits the RSC payload *before* the history write, so this
      // query can be issued from a page value the address bar has already moved
      // past. Dropping it stops a late page-N response from overwriting the
      // page-(N+1) products the server just rendered.
      if (requestedPage !== currentPageRef.current) return;

      setResolvedTotalPages(Math.max(1, Number(json?.pagination?.totalPages) || 1));
      const nextProducts = mapProducts(json.results);
      if (appendPage) {
        setDisplayProducts((current) => {
          const existingIds = new Set(current.map((product) => product.id));
          return [...current, ...nextProducts.filter((product) => !existingIds.has(product.id))];
        });
      } else {
        setDisplayProducts(nextProducts);
      }
    } catch {
      if (requestId !== activeRequestIdRef.current) return;
      if (requestedPage !== currentPageRef.current) return;
      if (appendPage) {
        setLoadMoreError(true);
      } else {
        setDisplayProducts(normalizedProducts);
        setResolvedTotalPages(Math.max(1, totalPages));
      }
    } finally {
      if (requestId === activeRequestIdRef.current) {
        if (loadingTimerRef.current) {
          clearTimeout(loadingTimerRef.current);
          loadingTimerRef.current = null;
        }
        setLoading(false);
        if (appendPage) setLoadingMore(false);
      }
    }
  }, [
    currentPage,
    filters,
    normalizedBaseCollections,
    normalizedEnforcedPriceRange,
    normalizedProducts,
    pageSize,
    requiredTag,
    scopedCollection,
    sort,
    totalPages,
  ]);

  // `products` is whatever the server rendered for the URL this page was opened
  // with, and chip/filter changes only rewrite history via replaceState (no RSC
  // refetch), so the prop never changes while the component is mounted. Remember
  // the query string the server saw: the short-circuit below may only trust the
  // prop while the URL still matches it. Otherwise, clearing a chip from a deep
  // link (/shop?chips=combo -> /shop) lands back in "default" state and would
  // keep showing the old server-rendered (filtered) list instead of refetching.
  const serverRenderedSearchRef = useRef<string | null>(null);
  if (serverRenderedSearchRef.current === null && typeof window !== "undefined") {
    serverRenderedSearchRef.current = window.location.search;
  }
  const urlMatchesServerRender =
    searchParams.toString() === (serverRenderedSearchRef.current || "").replace(/^\?/, "");

  useEffect(() => {
    if (!queryStateReady) return;

    // Infinite scroll stores the last appended page in the URL. On mobile, a
    // direct visit or refresh of that URL must rebuild the earlier pages too;
    // desktop pagination continues to render only the requested page.
    if (currentPage === page && urlMatchesServerRender) {
      setDisplayProducts(normalizedProducts);
      setResolvedTotalPages(Math.max(1, totalPages));
      if (currentPage <= 1 || currentPage > totalPages || !window.matchMedia("(max-width: 639px)").matches) {
        setRestoringInitialPages(false);
        return;
      }

      const restoreKey = `${searchParams.toString()}|${scopedCollection}|${requiredTag || ""}`;
      if (initialRestoreKeyRef.current === restoreKey) return;
      initialRestoreKeyRef.current = restoreKey;
      setRestoringInitialPages(true);
      let active = true;

      const restoreEarlierPages = async () => {
        try {
          const earlierPages: Product[][] = [];
          for (let firstPage = 1; firstPage < currentPage; firstPage += 4) {
            const pageNumbers = Array.from(
              { length: Math.min(4, currentPage - firstPage) },
              (_, index) => firstPage + index
            );
            const pageBatch = await Promise.all(pageNumbers.map(async (restorePage) => {
              const params = buildCatalogApiSearchParams({
                sort,
                filters,
                page: restorePage,
                pageSize,
                scopedCollection,
                baseCollections: normalizedBaseCollections,
                requiredTag,
                enforcedPriceRange: normalizedEnforcedPriceRange,
              });
              const json = await cachedJson<any>(`/api/products?${params.toString()}`, { ttlMs: 60_000 });
              return mapProducts(json?.results);
            }));
            earlierPages.push(...pageBatch);
          }
          if (!active) return;

          const restoredProducts = [...earlierPages.flat(), ...normalizedProducts];
          const seenIds = new Set<string>();
          setDisplayProducts(restoredProducts.filter((product) => {
            if (seenIds.has(product.id)) return false;
            seenIds.add(product.id);
            return true;
          }));
        } catch {
          if (active) setDisplayProducts(normalizedProducts);
        } finally {
          if (active) setRestoringInitialPages(false);
        }
      };

      void restoreEarlierPages();
      return () => {
        active = false;
        if (initialRestoreKeyRef.current === restoreKey) initialRestoreKeyRef.current = null;
      };
    }

    setRestoringInitialPages(false);
    doSearch();
  }, [
    currentPage,
    doSearch,
    filters,
    normalizedBaseCollections,
    normalizedEnforcedPriceRange,
    normalizedProducts,
    page,
    pageSize,
    queryStateReady,
    requiredTag,
    scopedCollection,
    searchParams,
    sort,
    totalPages,
    urlMatchesServerRender,
  ]);

  // Safety net: if the URL page is beyond the last available page (e.g. a deep
  // link like /shop?page=5&chips=combo, or back/forward after a filter shrinks
  // the result set), the fetch above returns an empty list. Bounce back to
  // page 1 instead of showing an empty grid.
  useEffect(() => {
    if (!queryStateReady || loading) return;
    if (currentPage > resolvedTotalPages) {
      syncUrlState(sort, filters, 1);
    }
  }, [currentPage, filters, loading, queryStateReady, resolvedTotalPages, sort, syncUrlState]);

  const handleFiltersChange = useCallback(
    (nextFilters: CatalogFiltersState) => {
      setFilters(nextFilters);
      syncUrlState(sort, nextFilters, 1);
    },
    [setFilters, sort, syncUrlState]
  );

  const handleSortChange = useCallback(
    (nextSort: CatalogSortValue) => {
      setSort(nextSort);
      syncUrlState(nextSort, filters, 1);
    },
    [filters, syncUrlState]
  );

  const handleChipsChange = useCallback(
    (nextChips: string[]) => {
      const next: CatalogFiltersState = { ...filters, chips: nextChips };
      setFilters(next);
      syncUrlState(sort, next, 1);
    },
    [filters, setFilters, sort, syncUrlState]
  );

  const handleLoadMore = useCallback(() => {
    if (loading || loadingMore || restoringInitialPages) return;
    appendNextPageRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(false);

    // A retry uses the same page already represented in the URL. A new load
    // advances the URL so the visible products remain linkable and restorable.
    if (loadMoreError) {
      void doSearch();
    } else if (currentPage < resolvedTotalPages) {
      syncUrlState(sort, filters, currentPage + 1);
    } else {
      appendNextPageRef.current = false;
      setLoadingMore(false);
    }
  }, [currentPage, doSearch, filters, loadMoreError, loading, loadingMore, resolvedTotalPages, restoringInitialPages, sort, syncUrlState]);

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || currentPage >= resolvedTotalPages || loadMoreError) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) handleLoadMore();
      },
      { rootMargin: "250px 0px" }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [currentPage, handleLoadMore, loadMoreError, resolvedTotalPages]);

  // Delayed skeleton trigger: only show shimmer if loading persists.
  // Fast (<350ms) filter/sort/page changes render instantly with no flash;
  // slow fetches flip showSkeleton=true so user sees placeholders.
  useEffect(() => {
    if (loadingMore) {
      if (loadingTimerRef.current) {
        clearTimeout(loadingTimerRef.current);
        loadingTimerRef.current = null;
      }
      setShowSkeleton(false);
      return;
    }
    if (!loading) {
      if (loadingTimerRef.current) {
        clearTimeout(loadingTimerRef.current);
        loadingTimerRef.current = null;
      }
      setShowSkeleton(false);
      return;
    }
    if (loadingTimerRef.current) clearTimeout(loadingTimerRef.current);
    setShowSkeleton(false);
    loadingTimerRef.current = setTimeout(() => {
      setShowSkeleton(true);
      loadingTimerRef.current = null;
    }, SKELETON_DELAY_MS);
    return () => {
      if (loadingTimerRef.current) {
        clearTimeout(loadingTimerRef.current);
        loadingTimerRef.current = null;
      }
    };
  }, [loading, loadingMore, SKELETON_DELAY_MS]);

  const skeletonCards = useMemo(
    () => Array.from({ length: SKELETON_COUNT }, (_, i) => i),
    [SKELETON_COUNT]
  );
  return (
    <>
      <div
        className="sticky bg-white/95 dark:bg-gray-900/95 border-b border-gray-200 dark:border-gray-800 py-4 z-50 shadow-sm backdrop-blur rounded-xl"
        style={{ top: "var(--ss-header-offset, 64px)" }}
      >
        <div className="flex items-center justify-between gap-4 px-4">
          <div className="flex items-center gap-3">
            <FilterDrawer
              filters={filters}
              onFiltersChange={handleFiltersChange}
              facets={facets}
              hideCollections={hideCollections}
              forcedCollection={scopedCollection || null}
            />
          </div>
          <div className="flex items-center gap-3">
            <SortDropdown value={sort} onChange={handleSortChange} />
          </div>
        </div>
      </div>

      {/* Quick-pick chips: below the filter bar, above the grid. Multi-select,
          OR-ed server side so pagination totals stay honest. */}
      <QuickFilterChips selected={filters.chips || []} onChange={handleChipsChange} />

      {/* Delayed skeleton grid: only when fetch is genuinely slow (>350ms).
          Fast renders keep showing current products -> zero flash, max perf. */}
      {showSkeleton || restoringInitialPages ? (
        <div
          className="mt-8 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 md:gap-6 pb-12 items-stretch auto-rows-fr"
          aria-hidden="true"
        >
          {skeletonCards.map((key) => (
            <div
              key={key}
              className="overflow-hidden rounded-xl border border-[var(--auth-border)] bg-white shadow-[0_10px_25px_rgba(0,0,0,0.06)] animate-pulse"
            >
              <div className="aspect-square w-full bg-gradient-to-br from-stone-200 via-stone-100 to-emerald-50" />
              <div className="p-4 space-y-2.5">
                <div className="h-3.5 rounded-md bg-stone-200 w-11/12" />
                <div className="h-3.5 rounded-md bg-stone-200 w-2/3" />
                <div className="flex items-center justify-between pt-1">
                  <div className="h-4 rounded-md bg-emerald-100 w-16" />
                  <div className="h-6 rounded-full bg-stone-200 w-16" />
                </div>
                <div className="h-9 rounded-lg bg-stone-200 w-full" />
              </div>
            </div>
          ))}
        </div>
      ) : (
      <div className="mt-8 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 md:gap-6 pb-12 items-stretch auto-rows-fr">
        {displayProducts.map((product) => (
          <div key={product.id} className="h-full">
            <ProductCard product={product} collectionHandle={collectionHandle} productBasePath={productBasePath} />
          </div>
        ))}
      </div>
      )}

      {(currentPage < resolvedTotalPages || loadingMore || loadMoreError) && (
        <div
          ref={loadMoreSentinelRef}
          className="mt-2 mb-8 flex min-h-12 flex-col items-center justify-center gap-2"
          aria-live="polite"
          aria-busy={loadingMore}
        >
          {loadingMore && <p className="text-sm text-[var(--auth-muted)]">Loading more products…</p>}
          {loadMoreError && (
            <>
              <p className="text-sm text-[var(--auth-muted)]" role="status">
                Couldn&apos;t load more products. Please try again.
              </p>
              <button type="button" onClick={handleLoadMore} className="text-sm font-semibold text-emerald-700 underline">
                Try again
              </button>
            </>
          )}
        </div>
      )}
      <div className="hidden sm:block">
        <Pagination page={currentPage} total={Math.max(1, resolvedTotalPages)} queryString={paginationQueryString} />
      </div>
    </>
  );
}
