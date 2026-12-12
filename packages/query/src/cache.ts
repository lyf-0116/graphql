import { hashQueryKey, keyStartsWith, type QueryKey } from './key.js'
import { Query } from './query.js'
import type { QueryListener, QueryOptions, QueryState } from './types.js'

interface CacheEntry {
  keyHash: string
  queryKey: QueryKey
  // Entries are heterogeneous across generic TData; the public methods of
  // the cache re-attach the requested type at their own generic boundary.
  query: Query<any>
}

/**
 * Holds every live query, partitioned by scope.
 *
 * `Map<scope, Map<keyHash, Query>>` means two users running the same query
 * get two physically separate entries. There is no shared bucket that could
 * leak one user's data into another user's subscription.
 */
export class QueryCache {
  private readonly entries = new Map<string, Map<string, CacheEntry>>()

  private scopeMap(scope: string): Map<string, CacheEntry> {
    let scoped = this.entries.get(scope)
    if (!scoped) {
      scoped = new Map()
      this.entries.set(scope, scoped)
    }
    return scoped
  }

  private entry(scope: string, keyHash: string): CacheEntry | undefined {
    return this.entries.get(scope)?.get(keyHash)
  }

  /**
   * Returns the existing query for the options, or builds one. The queryFn is
   * only invoked through `Query.fetch`, so this never triggers a request.
   */
  getOrCreate<TData>(options: QueryOptions<TData>): Query<TData> {
    const scope = options.scope ?? DEFAULT_SCOPE
    const keyHash = hashQueryKey(options.queryKey)
    const scoped = this.scopeMap(scope)
    const existing = scoped.get(keyHash)

    if (existing) {
      return existing.query
    }

    const query = new Query<TData>({ ...options, scope })
    scoped.set(keyHash, { keyHash, queryKey: options.queryKey, query })
    return query
  }

  get<TData>(queryKey: QueryKey, scope?: string): Query<TData> | undefined {
    return this.entry(scope ?? DEFAULT_SCOPE, hashQueryKey(queryKey))?.query
  }

  getState<TData>(
    queryKey: QueryKey,
    scope?: string,
  ): QueryState<TData> | undefined {
    return this.get<TData>(queryKey, scope)?.getState()
  }

  subscribe<TData>(
    queryKey: QueryKey,
    listener: QueryListener<any>,
    scope?: string,
  ): () => void {
    const query = this.entry(scope ?? DEFAULT_SCOPE, hashQueryKey(queryKey))
    if (!query) {
      return () => {}
    }
    return query.query.subscribe(listener)
  }

  /**
   * Invalidates exact key matches and, for `{ prefix }` entries, every key
   * whose hash starts with the prefix hash. Returns queries that still have
   * active subscribers so the client can await their refetches.
   */
  invalidate(
    targets: ReadonlyArray<QueryKey | { prefix: QueryKey }>,
    scope?: string,
  ): Array<Promise<QueryState> | undefined> {
    const scoped = this.entries.get(scope ?? DEFAULT_SCOPE)
    if (!scoped) {
      return []
    }

    const exactHashes = new Set(
      targets
        .filter((target): target is QueryKey => !('prefix' in target))
        .map((target) => hashQueryKey(target)),
    )
    const prefixKeys = targets
      .filter((target): target is { prefix: QueryKey } => 'prefix' in target)
      .map((target) => target.prefix)

    const refetches: Array<Promise<QueryState> | undefined> = []

    for (const cached of scoped.values()) {
      const matchesExact = exactHashes.has(cached.keyHash)
      const matchesPrefix = prefixKeys.some((prefixKey) =>
        keyStartsWith(cached.queryKey, prefixKey),
      )

      if (matchesExact || matchesPrefix) {
        refetches.push(cached.query.invalidate())
      }
    }

    return refetches
  }

  /**
   * Reclaims a single entry once its last listener leaves. Only invoked from
   * an unsubscribe cleanup path for that exact key, so unrelated queries and
   * imperative prefetches (which intentionally have no listeners) are never
   * reclaimed out from under their callers.
   */
  collectGarbage(queryKey: QueryKey, scope?: string): void {
    const resolvedScope = scope ?? DEFAULT_SCOPE
    const scoped = this.entries.get(resolvedScope)
    if (!scoped) {
      return
    }

    const keyHash = hashQueryKey(queryKey)
    const cached = scoped.get(keyHash)
    if (cached && !cached.query.hasListeners()) {
      cached.query.destroy()
      scoped.delete(keyHash)

      if (scoped.size === 0) {
        this.entries.delete(resolvedScope)
      }
    }
  }

  clearScope(scope: string): void {
    const scoped = this.entries.get(scope)
    if (!scoped) {
      return
    }

    for (const cached of scoped.values()) {
      cached.query.destroy()
    }
    this.entries.delete(scope)
  }

  size(scope?: string): number {
    if (scope) {
      return this.entries.get(scope)?.size ?? 0
    }

    let total = 0
    for (const scoped of this.entries.values()) {
      total += scoped.size
    }
    return total
  }
}

export const DEFAULT_SCOPE = '__default__'
