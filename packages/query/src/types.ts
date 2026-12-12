import type { QueryKey } from './key.js'

export type QueryStatus = 'pending' | 'error' | 'success'

export interface QueryState<TData = unknown> {
  data: TData | undefined
  error: unknown
  status: QueryStatus
  /**
   * True while a request is in flight, including background refetches.
   */
  isFetching: boolean
  /**
   * False until the first successful fetch completes. Lets consumers keep
   * showing stale data instead of a loading spinner on refetch.
   */
  isLoading: boolean
  /**
   * Epoch milliseconds (or a monotonic value) of the last successful fetch.
   */
  dataUpdatedAt: number
  /**
   * Epoch milliseconds of the latest error.
   */
  errorUpdatedAt: number
  /**
   * Incremented on every state transition. Subscribers use it as a version
   * so a stale notification can never overwrite a newer state.
   */
  version: number
}

export type QueryListener<TData = unknown> = (state: QueryState<TData>) => void

export type Unsubscribe = () => void

export interface QueryOptions<TData> {
  queryKey: QueryKey
  queryFn: (context: QueryFunctionContext) => Promise<TData> | TData
  /**
   * Data stays fresh for this many ms. A refetch while fresh is a no-op.
   * Defaults to 0, which means stale-while-revalidate on every subscriber.
   */
  staleTime?: number
  /**
   * Optional scope (e.g. user id / tenant id). Queries are partitioned by
   * scope, so two users with the same query key never share a cache entry.
   */
  scope?: string
}

export interface QueryFunctionContext {
  queryKey: QueryKey
  signal: AbortSignal
}

export interface MutationOptions<TData, TVariables> {
  mutationFn: (variables: TVariables) => Promise<TData> | TData
  /**
   * Query keys (or partial key prefixes) that must be invalidated once the
   * mutation settles successfully.
   */
  invalidateKeys?: ReadonlyArray<QueryKey | { prefix: QueryKey }>
}

export interface MutationState<TData = unknown> {
  data: TData | undefined
  error: unknown
  isPending: boolean
  isSuccess: boolean
  isError: boolean
}
