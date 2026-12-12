import { describe, expect, it, vi } from 'vitest'

import { QueryClient } from '../client.js'
import { hashQueryKey } from '../key.js'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('QueryClient core', () => {
  it('deduplicates concurrent fetches: one queryFn call per query', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn<[], Promise<number>>().mockResolvedValue(42)

    const options = {
      queryKey: ['value'],
      queryFn,
    }

    const results = await Promise.all([
      client.fetchQuery(options),
      client.fetchQuery(options),
      client.fetchQuery(options),
    ])

    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(results.every((state) => state.data === 42)).toBe(true)
  })

  it('deduplicates even concurrent forced refetches into one request', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn<[], Promise<string>>().mockResolvedValue('fresh')

    const query = client.cache.getOrCreate({
      queryKey: ['forced'],
      queryFn,
    })

    // Simulate many subscribers being invalidated on the same tick.
    const results = await Promise.all(
      Array.from({ length: 50 }, () => query.fetch({ force: true })),
    )

    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(results.every((state) => state.data === 'fresh')).toBe(true)
  })

  it('keeps subscribers independent: unsubscribing one leaves the others updating', async () => {
    const client = new QueryClient()
    const queryFn = vi
      .fn<[], Promise<number>>()
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2)

    const options = { queryKey: ['shared'], queryFn }

    const listenerA = vi.fn()
    const listenerB = vi.fn()

    const unsubscribeA = client.subscribe(options, listenerA)
    const unsubscribeB = client.subscribe(options, listenerB)

    await flush()
    expect(listenerA).toHaveBeenCalled()
    expect(listenerB).toHaveBeenCalled()

    // Component A unmounts. B must stay subscribed to the same query.
    unsubscribeA()

    const query = client.cache.get(['shared'])!
    expect(query.listenerCount).toBe(1)

    await query.fetch({ force: true })

    const lastCall = listenerB.mock.lastCall?.[0]
    expect(lastCall?.data).toBe(2)

    unsubscribeB()
    client.cache.collectGarbage(['shared'])
    expect(client.cache.size()).toBe(0)
  })

  it('does not let listener sets grow: 100 subscribe/unsubscribe cycles leave zero entries', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn().mockResolvedValue('ok')
    const options = { queryKey: ['cycled'], queryFn }

    const unsubscribes: Array<() => void> = []
    for (let index = 0; index < 100; index++) {
      unsubscribes.push(client.subscribe(options, () => {}))
    }

    const query = client.cache.get(['cycled'])!
    expect(query.listenerCount).toBe(100)

    for (const unsubscribe of unsubscribes) {
      unsubscribe()
    }

    expect(query.listenerCount).toBe(0)
    expect(client.cache.size()).toBe(0)
  })

  it('invalidates and refetches active queries after a mutation', async () => {
    const client = new QueryClient()
    const listQueryFn = vi
      .fn<[], Promise<string[]>>()
      .mockResolvedValueOnce(['a'])
      .mockResolvedValueOnce(['a', 'b'])

    const listener = vi.fn()
    const unsubscribe = client.subscribe(
      { queryKey: ['posts'], queryFn: listQueryFn },
      listener,
    )

    await flush()
    expect(listQueryFn).toHaveBeenCalledTimes(1)

    await client.mutate(
      {
        mutationFn: async () => 'created',
        invalidateKeys: [['posts']],
      },
      undefined,
    )

    expect(listQueryFn).toHaveBeenCalledTimes(2)
    const latest = listener.mock.lastCall?.[0]
    expect(latest.data).toEqual(['a', 'b'])

    unsubscribe()
  })

  it('marks inactive queries stale and refetches lazily on the next subscribe', async () => {
    const client = new QueryClient()
    const queryFn = vi
      .fn()
      .mockResolvedValueOnce('v1')
      .mockResolvedValueOnce('v2')

    const unsubscribe = client.subscribe(
      { queryKey: ['lazy'], queryFn },
      () => {},
    )
    await flush()
    unsubscribe()

    // No listeners: invalidation must not fire a background request.
    await client.mutate(
      {
        mutationFn: async () => {},
        invalidateKeys: [['lazy']],
      },
      undefined,
    )
    expect(queryFn).toHaveBeenCalledTimes(1)

    // Re-subscribing fetches the fresh value without a manual refresh.
    const states: Array<{ data?: unknown }> = []
    const resubscribe = client.subscribe(
      { queryKey: ['lazy'], queryFn },
      (state) => states.push(state),
    )
    await flush()

    expect(queryFn).toHaveBeenCalledTimes(2)
    expect(states.at(-1)?.data).toBe('v2')
    resubscribe()
  })

  it('supports prefix invalidation for related queries', async () => {
    const client = new QueryClient()
    const postsListFn = vi
      .fn()
      .mockResolvedValueOnce(['post-v1'])
      .mockResolvedValueOnce(['post-v2'])
    const postDetailFn = vi
      .fn()
      .mockResolvedValueOnce({ id: 1, v: 1 })
      .mockResolvedValueOnce({ id: 1, v: 2 })
    const otherFn = vi.fn().mockResolvedValue(['user'])

    const listStates: Array<{ data?: unknown }> = []
    const detailStates: Array<{ data?: unknown }> = []

    const off1 = client.subscribe(
      { queryKey: ['posts', 'list', { page: 1 }], queryFn: postsListFn },
      (state) => listStates.push(state),
    )
    const off2 = client.subscribe(
      { queryKey: ['posts', 'detail', 1], queryFn: postDetailFn },
      (state) => detailStates.push(state),
    )
    const off3 = client.subscribe(
      { queryKey: ['users', 'list'], queryFn: otherFn },
      () => {},
    )
    await flush()

    await client.mutate(
      {
        mutationFn: async () => {},
        invalidateKeys: [{ prefix: ['posts'] }],
      },
      undefined,
    )
    await flush()

    expect(postsListFn).toHaveBeenCalledTimes(2)
    expect(postDetailFn).toHaveBeenCalledTimes(2)
    expect(otherFn).toHaveBeenCalledTimes(1)
    expect(listStates.at(-1)?.data).toEqual(['post-v2'])
    expect(detailStates.at(-1)?.data).toEqual({ id: 1, v: 2 })

    off1()
    off2()
    off3()
  })

  it('treats keys with different variable values as different cache entries (pagination)', async () => {
    expect(hashQueryKey(['posts', { page: 1 }])).not.toBe(
      hashQueryKey(['posts', { page: 2 }]),
    )

    const client = new QueryClient()
    const queryFn = vi.fn(async ({ queryKey }) => {
      const [{ page }] = [queryKey[1] as { page: number }]
      return `page-${page}`
    })

    const page1 = await client.fetchQuery({
      queryKey: ['posts', { page: 1 }],
      queryFn,
    })
    const page3 = await client.fetchQuery({
      queryKey: ['posts', { page: 3 }],
      queryFn,
    })
    const backToPage1 = await client.fetchQuery({
      queryKey: ['posts', { page: 1 }],
      queryFn,
    })

    expect(page1.data).toBe('page-1')
    expect(page3.data).toBe('page-3')
    expect(backToPage1.data).toBe('page-1')
  })

  it('ignores object property order when hashing keys', () => {
    expect(hashQueryKey(['posts', { page: 1, pageSize: 10 }])).toBe(
      hashQueryKey(['posts', { pageSize: 10, page: 1 }]),
    )
  })

  it('keeps out-of-order responses bound to their own key instead of cross-writing', async () => {
    const client = new QueryClient()
    let resolvePage1: (value: string) => void = () => {}
    let resolvePage3: (value: string) => void = () => {}

    const page1Promise = new Promise<string>((resolve) => {
      resolvePage1 = resolve
    })
    const page3Promise = new Promise<string>((resolve) => {
      resolvePage3 = resolve
    })

    const queryFn = vi.fn(({ queryKey }) => {
      const page = (queryKey[1] as { page: number }).page
      return page === 1 ? page1Promise : page3Promise
    })

    // User requests page 1 (slow), then page 3 (fast). These are distinct
    // cache entries, so the late page-1 response can never overwrite page 3.
    const page1Query = client.cache.getOrCreate({
      queryKey: ['feed', { page: 1 }],
      queryFn,
    })
    const page3Query = client.cache.getOrCreate({
      queryKey: ['feed', { page: 3 }],
      queryFn,
    })

    const firstFetch = page1Query.fetch()
    const secondFetch = page3Query.fetch()

    resolvePage3('page-3')
    resolvePage1('page-1')

    await Promise.all([firstFetch, secondFetch])

    expect(page3Query.getState().data).toBe('page-3')
    expect(page1Query.getState().data).toBe('page-1')

    // Navigating back to page 1 must show page 1, never the page 2/3 data.
    const backHome = await client.fetchQuery({
      queryKey: ['feed', { page: 1 }],
      queryFn,
    })
    expect(backHome.data).toBe('page-1')
  })

  it('partitions cache per scope so two users never share data', async () => {
    const clientA = new QueryClient({ getScope: () => 'user-1' })
    const clientB = new QueryClient({ getScope: () => 'user-2' })

    const queryFnA = vi.fn(async () => 'data-for-user-1')
    const queryFnB = vi.fn(async () => 'data-for-user-2')

    const options = {
      queryKey: ['permissions', 'me'],
    }

    const resultA = await clientA.fetchQuery({
      ...options,
      queryFn: queryFnA,
    })
    const resultB = await clientB.fetchQuery({
      ...options,
      queryFn: queryFnB,
    })

    expect(resultA.data).toBe('data-for-user-1')
    expect(resultB.data).toBe('data-for-user-2')

    // Same client, same key, explicit scope switch also stays isolated.
    const shared = new QueryClient()
    const scopedFnA = vi.fn(async () => 'data-for-user-1')
    const scopedFnB = vi.fn(async () => 'data-for-user-2')
    const scopedA = await shared.fetchQuery({
      ...options,
      scope: 'user-1',
      queryFn: scopedFnA,
    })
    const scopedB = await shared.fetchQuery({
      ...options,
      scope: 'user-2',
      queryFn: scopedFnB,
    })

    expect(scopedA.data).not.toBe(scopedB.data)
    expect(shared.cache.size()).toBe(2)

    // Logout wipes that user's bucket only.
    shared.clearScope('user-1')
    expect(shared.cache.size()).toBe(1)
    expect(shared.getQueryState(options.queryKey, 'user-2')?.data).toBe(
      'data-for-user-2',
    )
  })

  it('switches scope when getScope changes without leaking prior data', async () => {
    let currentUser = 'user-1'
    const client = new QueryClient({ getScope: () => currentUser })
    const queryFn = vi.fn(async () => currentUser)

    const first = await client.fetchQuery({
      queryKey: ['profile'],
      queryFn,
    })
    expect(first.data).toBe('user-1')

    currentUser = 'user-2'
    const second = await client.fetchQuery({
      queryKey: ['profile'],
      queryFn,
    })

    expect(second.data).toBe('user-2')
    expect(client.cache.size()).toBe(2)
  })

  it('respects staleTime: fresh data skips refetch, stale data revalidates', async () => {
    vi.useFakeTimers()
    const client = new QueryClient({ defaultStaleTime: 1000 })
    const queryFn = vi.fn().mockResolvedValue('x')
    const options = { queryKey: ['timed'], queryFn }

    await client.fetchQuery(options)
    await client.fetchQuery(options)
    expect(queryFn).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1001)
    await client.fetchQuery(options)
    expect(queryFn).toHaveBeenCalledTimes(2)

    vi.useRealTimers()
  })

  it('keeps imperative prefetches alive when an unrelated subscription unmounts', async () => {
    const client = new QueryClient()
    const prefetchFn = vi.fn().mockResolvedValue('prefetched')
    const watchedFn = vi.fn().mockResolvedValue('watched')

    await client.fetchQuery({
      queryKey: ['prefetch'],
      queryFn: prefetchFn,
    })

    const unsubscribe = client.subscribe(
      { queryKey: ['watched'], queryFn: watchedFn },
      () => {},
    )
    await flush()
    unsubscribe()

    expect(
      client.getQueryState(['prefetch'])?.data,
    ).toBe('prefetched')
    expect(client.cache.get(['watched'])).toBeUndefined()
  })
})
