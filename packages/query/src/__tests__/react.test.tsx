import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { QueryClient } from '../client.js'
import { QueryClientProvider } from '../react/context.js'
import { useMutation } from '../react/useMutation.js'
import { useQuery } from '../react/useQuery.js'

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

function Harness({
  client,
  children,
}: {
  client: QueryClient
  children: React.ReactNode
}) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

function Viewer({
  queryKey,
  queryFn,
  label,
}: {
  queryKey: readonly unknown[]
  queryFn: () => Promise<string>
  label: string
}) {
  const { data, isLoading } = useQuery({ queryKey, queryFn })
  return (
    <div>
      {label}: {isLoading ? 'loading' : data}
    </div>
  )
}

describe('React bindings', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('two components share one fetch and both render the data', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn().mockResolvedValue('shared-data')

    render(
      <Harness client={client}>
        <Viewer label="A" queryKey={['shared']} queryFn={queryFn} />
        <Viewer label="B" queryKey={['shared']} queryFn={queryFn} />
      </Harness>,
    )

    await flush()

    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(screen.getByText('A: shared-data')).toBeTruthy()
    expect(screen.getByText('B: shared-data')).toBeTruthy()
  })

  it('unmounting one subscriber keeps the other one live through invalidation', async () => {
    const client = new QueryClient()
    const queryFn = vi
      .fn()
      .mockResolvedValueOnce('v1')
      .mockResolvedValueOnce('v2')

    function App({ showA }: { showA: boolean }) {
      return (
        <Harness client={client}>
          {showA && <Viewer label="A" queryKey={['same']} queryFn={queryFn} />}
          <Viewer label="B" queryKey={['same']} queryFn={queryFn} />
        </Harness>
      )
    }

    const { rerender } = render(<App showA={true} />)
    await flush()

    // A unmounts; B stays.
    rerender(<App showA={false} />)

    const query = client.cache.get(['same'])!
    expect(query.listenerCount).toBe(1)

    await act(async () => {
      await client.mutate(
        {
          mutationFn: async () => {},
          invalidateKeys: [['same']],
        },
        undefined,
      )
    })

    expect(queryFn).toHaveBeenCalledTimes(2)
    expect(screen.getByText('B: v2')).toBeTruthy()
  })

  it('refetches automatically when the page variable changes (pagination)', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn(async ({ queryKey }) => {
      const [{ page }] = [queryKey[1] as { page: number }]
      return `page-${page}`
    })

    function Pager({ page }: { page: number }) {
      return (
        <Harness client={client}>
          <Viewer label="P" queryKey={['posts', { page }]} queryFn={queryFn} />
        </Harness>
      )
    }

    const { rerender } = render(<Pager page={1} />)
    await flush()
    expect(screen.getByText('P: page-1')).toBeTruthy()

    rerender(<Pager page={3} />)
    await flush()
    expect(screen.getByText('P: page-3')).toBeTruthy()

    rerender(<Pager page={1} />)
    await flush()
    expect(screen.getByText('P: page-1')).toBeTruthy()
    expect(screen.queryByText('P: page-2')).toBeNull()
  })

  it('useMutation invalidates related queries so lists update without manual refresh', async () => {
    const client = new QueryClient()
    const listFn = vi
      .fn()
      .mockResolvedValueOnce(['one'])
      .mockResolvedValueOnce(['one', 'two'])

    function List() {
      const { data, isLoading } = useQuery({
        queryKey: ['items'],
        queryFn: listFn,
      })
      return <div>{isLoading ? 'loading' : data!.join(',')}</div>
    }

    function CreateButton() {
      const { mutateAsync } = useMutation({
        mutationFn: async () => 'created',
        invalidateKeys: [['items']],
      })
      return (
        <button
          onClick={() => {
            void mutateAsync(undefined)
          }}
        >
          create
        </button>
      )
    }

    render(
      <Harness client={client}>
        <List />
        <CreateButton />
      </Harness>,
    )

    await flush()
    expect(screen.getByText('one')).toBeTruthy()

    await act(async () => {
      screen.getByText('create').click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(listFn).toHaveBeenCalledTimes(2)
    expect(screen.getByText('one,two')).toBeTruthy()
  })

  it('isolates subscribers of two scopes even with identical query keys', async () => {
    const queryFn = vi.fn(async () => 'ignored')
    const clientOne = new QueryClient({ getScope: () => 'user-a' })
    const clientTwo = new QueryClient({ getScope: () => 'user-b' })

    function Scoped({
      client,
      label,
      value,
    }: {
      client: QueryClient
      label: string
      value: string
    }) {
      const { data } = useQuery(
        {
          queryKey: ['permissions'],
          queryFn: async () => value,
        },
        client,
      )
      return (
        <div>
          {label}:{String(data)}
        </div>
      )
    }

    render(
      <>
        <Harness client={clientOne}>
          <Scoped client={clientOne} label="A" value="admin" />
        </Harness>
        <Harness client={clientTwo}>
          <Scoped client={clientTwo} label="B" value="guest" />
        </Harness>
      </>,
    )

    await flush()

    expect(screen.getByText('A:admin')).toBeTruthy()
    expect(screen.getByText('B:guest')).toBeTruthy()
    expect(queryFn).not.toHaveBeenCalled()
  })
})
