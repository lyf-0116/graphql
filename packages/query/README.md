# @redwoodjs/query

An isomorphic query layer shared by the web and api sides. The core is
framework-agnostic; React components use a thin hooks wrapper on top.

## Why

The layer is built around four guarantees that matter in an internal admin
tool where many components and many users touch the same data:

1. **Independent subscribers.** Multiple components subscribed to the same
   query share one cache entry and one in-flight request. Unmounting one
   component removes only its own listener; the others keep updating.
2. **Automatic invalidation.** After a mutation, the declared queries are
   marked stale and active ones refetch immediately — no manual page refresh.
3. **Correct pagination.** A query is identified by the full key including
   variables, so page 1 and page 3 are different entries and going back to
   page 1 never returns page 2/3 data.
4. **Per-user isolation.** Queries are partitioned by scope (e.g. user id).
   Two users running the same key never share a cache entry or see each
   other's data.

The extra cost of one query is constant: concurrent subscribers and
concurrent refetches collapse onto a single in-flight promise, and listeners
are garbage collected when their last subscriber unmounts.

## Core usage (framework-agnostic)

```ts
import { QueryClient } from '@redwoodjs/query'

const client = new QueryClient({
  // Scope every query to the current user. Evaluated on each call.
  getScope: () => context.currentUser?.id,
})

// Subscribe; many subscribers share one request.
const unsubscribe = client.subscribe(
  {
    queryKey: ['posts', { page: 1 }],
    queryFn: ({ signal }) => fetchPosts({ page: 1, signal }),
  },
  (state) => render(state),
)

// Imperative fetch with in-flight deduplication.
const state = await client.fetchQuery({
  queryKey: ['posts', { page: 1 }],
  queryFn: () => fetchPosts({ page: 1 }),
})

// Mutation: invalidate the posts family, then active queries refetch.
await client.mutate(
  {
    mutationFn: (input) => createPost(input),
    invalidateKeys: [{ prefix: ['posts'] }],
  },
  { title: 'Hello' },
)

unsubscribe()
```

## React usage

```tsx
import {
  QueryClientProvider,
  useMutation,
  useQuery,
} from '@redwoodjs/query/react'

function Posts({ page }: { page: number }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['posts', { page }],
    queryFn: () => fetchPosts({ page }),
  })

  if (isLoading) return <Spinner />
  if (error) return <ErrorMessage error={error} />
  return <PostList posts={data} />
}

function NewPostButton() {
  const { mutateAsync } = useMutation({
    mutationFn: createPost,
    invalidateKeys: [{ prefix: ['posts'] }],
  })
  return <button onClick={() => mutateAsync({ title: 'Hi' })}>Add</button>
}

export function App() {
  return (
    <QueryClientProvider client={client}>
      <Posts page={1} />
      <NewPostButton />
    </QueryClientProvider>
  )
}
```

## Keys and scopes

- Keys are arrays serialized with an order-independent stable hash, so
  `['posts', { page: 1, size: 10 }]` and `['posts', { size: 10, page: 1 }]`
  are the same entry, while different variable values are different entries.
- `invalidateKeys` accepts exact keys (`['posts', 1]`) or structural prefixes
  (`{ prefix: ['posts'] }`) matched by value, not fragile string prefixes.
- Call `client.clearScope(userId)` on logout to drop that user's bucket.
