import { createContext, createElement, useContext } from 'react'

import type { QueryClient } from '../client.js'

const QueryClientContext = createContext<QueryClient | undefined>(undefined)

export interface QueryClientProviderProps {
  client: QueryClient
  children?: React.ReactNode
}

export function QueryClientProvider({
  client,
  children,
}: QueryClientProviderProps) {
  return createElement(QueryClientContext.Provider, { value: client }, children)
}

export function useQueryClient(): QueryClient {
  const client = useContext(QueryClientContext)
  if (!client) {
    throw new Error(
      'useQuery/useMutation must be used inside a <QueryClientProvider>.',
    )
  }
  return client
}
