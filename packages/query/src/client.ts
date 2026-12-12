import { QueryCache } from './cache.js'
import type { QueryKey } from './key.js'
import type {
  MutationOptions,
  QueryListener,
  QueryOptions,
  QueryState,
  Unsubscribe,
} from './types.js'

export interface QueryClientOptions {
  /**
   * Default staleTime for queries that don't specify one.
   */
  defaultStaleTime?: number
  /**
   * Returns the active scope (e.g. current user id). The client evaluates
   * this on every call, so switching users naturally partitions new queries
   * without sharing any cached data.
   */
  getScope?: () => string | undefined
}

export interface SubscribeOptions<TData> extends Omit<
  QueryOptions<TData>,
  'scope'
> {
  scope?: string
  /**
   * When false (default) the first subscription triggers a fetch immediately.
   * Pass false to only read existing state.
   */
  fetchOnSubscribe?: boolean
}

/**
 * The framework-agnostic entry point. The React layer (`react/QueryClientProvider`,
 * `useQuery`, `useMutation`) is a thin wrapper over these primitives, which is
 * what lets the web and api sides share one query layer.
 */
export class QueryClient {
  public readonly cache = new QueryCache()
  private readonly defaultStaleTime: number
  private readonly getScope: () => string | undefined

  constructor(options: QueryClientOptions = {}) {
    this.defaultStaleTime = options.defaultStaleTime ?? 0
    this.getScope = options.getScope ?? (() => undefined)
  }

  resolveScope(explicitScope?: string): string | undefined {
    return explicitScope ?? this.getScope()
  }

  private resolveOptions<TData>(
    options: SubscribeOptions<TData>,
  ): QueryOptions<TData> {
    return {
      staleTime: this.defaultStaleTime,
      ...options,
      scope: this.resolveScope(options.scope),
    }
  }

  getQueryState<TData>(
    queryKey: QueryKey,
    scope?: string,
  ): QueryState<TData> | undefined {
    return this.cache.getState<TData>(queryKey, this.resolveScope(scope))
  }

  /**
   * Imperative fetch with in-flight deduplication. Calling this 100 times
   * concurrently for the same key still runs the queryFn once.
   */
  fetchQuery<TData>(
    options: SubscribeOptions<TData>,
  ): Promise<QueryState<TData>> {
    const resolved = this.resolveOptions(options)
    const query = this.cache.getOrCreate(resolved)
    return query.fetch()
  }

  /**
   * Subscribe to a query.
   *
   *  - Multiple subscribers share one Query and one in-flight fetch.
   *  - Unsubscribing only removes that listener; other subscribers keep
   *    receiving updates.
   *  - When the last listener leaves, the entry is garbage collected, so the
   *    listener set cannot grow without bound.
   */
  subscribe<TData>(
    options: SubscribeOptions<TData>,
    listener: QueryListener<TData>,
  ): Unsubscribe {
    const resolved = this.resolveOptions(options)
    const query = this.cache.getOrCreate<TData>(resolved)
    const unsubscribe = query.subscribe(listener)

    if (options.fetchOnSubscribe !== false) {
      void query.fetch()
    }

    let active = true
    return () => {
      if (!active) {
        return
      }
      active = false
      unsubscribe()
      this.cache.collectGarbage(resolved.queryKey, resolved.scope)
    }
  }

  /**
   * Runs a mutation and invalidates the declared query keys afterwards.
   * Active queries refetch immediately; inactive ones are marked stale and
   * refetched on next mount — no manual page refresh needed.
   */
  async mutate<TData, TVariables>(
    options: MutationOptions<TData, TVariables>,
    variables: TVariables,
  ): Promise<TData> {
    const result = await options.mutationFn(variables)

    if (options.invalidateKeys?.length) {
      const scope = this.resolveScope()
      const refetches = this.cache.invalidate(options.invalidateKeys, scope)
      await Promise.all(refetches)
    }

    return result
  }

  setQueryData<TData>(queryKey: QueryKey, data: TData, scope?: string): void {
    const resolvedScope = this.resolveScope(scope)
    const query = this.cache.getOrCreate<TData>({
      queryKey,
      queryFn: async () => data,
      scope: resolvedScope,
    })
    query.setData(data)
  }

  /**
   * Drops every cached query for a scope. Use it on logout/user switch to
   * guarantee no data survives across users.
   */
  clearScope(scope?: string): void {
    this.cache.clearScope(this.resolveScope(scope) ?? '__default__')
  }
}
