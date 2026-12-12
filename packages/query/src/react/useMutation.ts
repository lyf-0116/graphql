import { useCallback, useEffect, useRef, useState } from 'react'

import type { QueryClient } from '../client.js'
import type { MutationState, MutationOptions } from '../types.js'

import { useQueryClient } from './context.js'

function createInitialMutationState<TData>(): MutationState<TData> {
  return {
    data: undefined,
    error: undefined,
    isPending: false,
    isSuccess: false,
    isError: false,
  }
}

export interface UseMutationResult<
  TData,
  TVariables,
> extends MutationState<TData> {
  mutateAsync: (variables: TVariables) => Promise<TData>
  mutate: (variables: TVariables) => void
  reset: () => void
}

/**
 * Wraps `QueryClient.mutate`. On success the declared queries are invalidated
 * and active ones refetch automatically, so list pages update without a
 * manual refresh.
 */
export function useMutation<TData, TVariables>(
  options: MutationOptions<TData, TVariables>,
  clientOverride?: QueryClient,
): UseMutationResult<TData, TVariables> {
  const client = clientOverride ?? useQueryClient()
  const [state, setState] = useState<MutationState<TData>>(
    createInitialMutationState<TData>,
  )
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const mutateAsync = useCallback(
    async (variables: TVariables) => {
      setState({
        ...createInitialMutationState<TData>(),
        isPending: true,
      })

      try {
        const data = await client.mutate(options, variables)
        if (mounted.current) {
          setState({
            data,
            error: undefined,
            isPending: false,
            isSuccess: true,
            isError: false,
          })
        }
        return data
      } catch (error) {
        if (mounted.current) {
          setState({
            data: undefined,
            error,
            isPending: false,
            isSuccess: false,
            isError: true,
          })
        }
        throw error
      }
    },
    [client, options],
  )

  const mutate = useCallback(
    (variables: TVariables) => {
      void mutateAsync(variables)
    },
    [mutateAsync],
  )

  const reset = useCallback(() => {
    setState(createInitialMutationState<TData>())
  }, [])

  return { ...state, mutateAsync, mutate, reset }
}
