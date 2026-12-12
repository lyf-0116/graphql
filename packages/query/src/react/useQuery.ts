import { useCallback, useEffect, useRef, useState } from 'react'

import type { QueryClient, SubscribeOptions } from '../client.js'
import { hashQueryKey, type QueryKey } from '../key.js'
import type { QueryState } from '../types.js'

import { useQueryClient } from './context.js'

export interface UseQueryOptions<TData> extends Omit<
  SubscribeOptions<TData>,
  'queryKey' | 'queryFn'
> {
  queryKey: QueryKey
  queryFn: SubscribeOptions<TData>['queryFn']
}

export interface UseQueryResult<TData> extends QueryState<TData> {
  refetch: () => Promise<QueryState<TData>>
}

/**
 * Subscribes a component to a query.
 *
 * All components using the same key/scope attach to the same underlying Query,
 * and unmounting one component only removes its own listener — the others keep
 * receiving updates. The effect's cleanup runs on unmount and whenever the key
 * or scope changes, which is what makes pagination switch entries cleanly.
 */
export function useQuery<TData>(
  options: UseQueryOptions<TData>,
  clientOverride?: QueryClient,
): UseQueryResult<TData> {
  const client = clientOverride ?? useQueryClient()
  const { queryKey, queryFn, staleTime, scope } = options
  const resolvedScope = client.resolveScope(scope)
  const keyHash = hashQueryKey(queryKey)

  // Latest options without making the effect re-run on every render. Inline
  // arrays/functions get fresh identities each render; the cache entry is
  // identified by the hashed key, not the array reference.
  const optionsRef = useRef({ queryKey, queryFn, staleTime, resolvedScope })
  optionsRef.current = { queryKey, queryFn, staleTime, resolvedScope }

  const [state, setState] = useState<QueryState<TData>>(() =>
    client.cache
      .getOrCreate({
        queryKey,
        queryFn,
        staleTime,
        scope: resolvedScope,
      })
      .getState(),
  )

  // Re-runs on mount and whenever the identity of the resolved entry changes
  // (pagination, scope switch). A single effect owns both the listener and
  // the fetch, so cleanup always removes exactly this component's listener.
  useEffect(() => {
    // Snapshot the entry identity for this effect run. The ref keeps
    // updating on later renders, but cleanup must reclaim the query this
    // specific subscription owned — never whatever key is current later.
    const {
      queryKey: effectQueryKey,
      queryFn: effectQueryFn,
      staleTime: effectStaleTime,
      resolvedScope: effectScope,
    } = optionsRef.current
    const activeQuery = client.cache.getOrCreate({
      queryKey: effectQueryKey,
      queryFn: effectQueryFn,
      staleTime: effectStaleTime,
      scope: effectScope,
    })

    let mounted = true
    setState(activeQuery.getState())
    void activeQuery.fetch()

    const unsubscribe = activeQuery.subscribe((nextState) => {
      if (mounted) {
        setState(nextState)
      }
    })

    return () => {
      mounted = false
      unsubscribe()
      client.cache.collectGarbage(effectQueryKey, effectScope)
    }
  }, [client, keyHash, resolvedScope])

  const activeQuery = client.cache.getOrCreate({
    queryKey,
    queryFn,
    staleTime,
    scope: resolvedScope,
  })

  const refetch = useCallback(
    () => activeQuery.fetch({ force: true }),
    [activeQuery],
  )

  return { ...state, refetch }
}
