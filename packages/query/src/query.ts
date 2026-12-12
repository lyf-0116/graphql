import type {
  QueryFunctionContext,
  QueryListener,
  QueryOptions,
  QueryState,
  Unsubscribe,
} from './types.js'

function createInitialState<TData>(): QueryState<TData> {
  return {
    data: undefined,
    error: undefined,
    status: 'pending',
    isFetching: false,
    isLoading: true,
    dataUpdatedAt: 0,
    errorUpdatedAt: 0,
    version: 0,
  }
}

/**
 * A single cache entry.
 *
 * Invariants this class is responsible for:
 *  - Subscribers live in a Set, so unsubscribing one never affects the
 *    others and re-subscribing the same listener does not double-deliver.
 *  - Concurrent fetches share a single in-flight promise (constant extra
 *    cost per query, no fan-out with the number of subscribers).
 *  - Every transition bumps `version`; a slow stale response can never
 *    overwrite a newer state.
 */
export class Query<TData = unknown> {
  public readonly queryKey: QueryOptions<TData>['queryKey']
  public readonly scope: string | undefined
  private readonly queryFn: QueryOptions<TData>['queryFn']
  private readonly staleTime: number

  private state: QueryState<TData> = createInitialState<TData>()
  private readonly listeners = new Set<QueryListener<TData>>()

  private fetchPromise: Promise<QueryState<TData>> | undefined
  private abortController: AbortController | undefined
  /**
   * Every call to `fetch` gets a sequence number. Only the latest one is
   * allowed to commit state, which fixes out-of-order pagination responses.
   */
  private fetchSequence = 0

  constructor(options: QueryOptions<TData>) {
    this.queryKey = options.queryKey
    this.scope = options.scope
    this.queryFn = options.queryFn
    this.staleTime = options.staleTime ?? 0
  }

  getState(): QueryState<TData> {
    return this.state
  }

  hasListeners(): boolean {
    return this.listeners.size > 0
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  isFresh(now: number = Date.now()): boolean {
    return (
      this.state.dataUpdatedAt > 0 &&
      now - this.state.dataUpdatedAt < this.staleTime
    )
  }

  subscribe(listener: QueryListener<TData>): Unsubscribe {
    this.listeners.add(listener)

    let removed = false
    return () => {
      if (removed) {
        return
      }
      removed = true
      this.listeners.delete(listener)
    }
  }

  private setState(partial: Partial<QueryState<TData>>): QueryState<TData> {
    const nextState: QueryState<TData> = {
      ...this.state,
      ...partial,
      version: this.state.version + 1,
    }
    this.state = nextState

    for (const listener of this.listeners) {
      listener(nextState)
    }

    return nextState
  }

  /**
   * Runs the query function. Concurrent calls share one in-flight promise,
   * so 100 subscribers triggering a fetch still results in exactly one
   * network request.
   */
  fetch(
    options: { force?: boolean; now?: number } = {},
  ): Promise<QueryState<TData>> {
    const { force = false, now = Date.now() } = options

    if (!force && this.isFresh(now)) {
      return Promise.resolve(this.state)
    }

    // Any concurrent caller — forced or not — joins the single in-flight
    // request. This is what keeps the per-query extra cost constant: 100
    // subscribers invalidated together still trigger one queryFn call.
    if (this.fetchPromise) {
      return this.fetchPromise
    }

    // Only genuinely new requests consume a sequence number. Concurrent
    // callers that share the in-flight promise must not bump it, otherwise
    // the original request could no longer commit its result.
    const sequence = ++this.fetchSequence

    this.abortController = new AbortController()
    const context: QueryFunctionContext = {
      queryKey: this.queryKey,
      signal: this.abortController.signal,
    }

    const promise = Promise.resolve()
      .then(() => this.queryFn(context))
      .then((data) => {
        let committedState = this.state
        if (sequence === this.fetchSequence) {
          committedState = this.setState({
            data,
            error: undefined,
            status: 'success',
            isLoading: false,
            isFetching: false,
            dataUpdatedAt: Date.now(),
          })
        }
        return committedState
      })
      .catch((error: unknown) => {
        let committedState = this.state
        if (sequence === this.fetchSequence) {
          committedState = this.setState({
            error,
            status: 'error',
            isLoading: false,
            isFetching: false,
            errorUpdatedAt: Date.now(),
          })
        }
        return committedState
      })

    // Register the in-flight slot BEFORE notifying listeners. A listener
    // notified by the `isFetching` setState below can re-entrantly call
    // fetch() on the same tick; it must find and share this promise rather
    // than start a competing request that clears the slot.
    this.fetchPromise = promise

    this.setState({ isFetching: true })

    // Release the slot after the result chain settles. The slot is registered
    // before listeners are notified, so re-entrant fetch() calls during a
    // setState notification share this promise instead of replacing it.
    void promise.finally(() => {
      if (sequence === this.fetchSequence) {
        this.fetchPromise = undefined
        this.abortController = undefined
      }
    })

    return promise
  }

  /**
   * Marks cached data as stale and, when the entry still has subscribers,
   * refetches immediately. Entries without subscribers are refetched lazily
   * on the next subscription, which keeps background work proportional to
   * what the UI actually needs.
   */
  invalidate(now: number = Date.now()): Promise<QueryState<TData>> | undefined {
    // Mark stale through the same transition path as fetches so the version
    // counter and every listener see a single, consistent notification.
    this.setState({ dataUpdatedAt: 0 })

    if (this.listeners.size === 0) {
      return undefined
    }

    return this.fetch({ force: true, now })
  }

  setData(data: TData): void {
    this.setState({
      data,
      error: undefined,
      status: 'success',
      isLoading: false,
      isFetching: false,
      dataUpdatedAt: Date.now(),
    })
  }

  destroy(): void {
    this.listeners.clear()
    this.abortController?.abort()
    this.fetchPromise = undefined
  }
}
