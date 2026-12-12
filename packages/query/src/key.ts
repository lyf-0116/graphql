/**
 * Stable, order-independent serialization for query keys.
 *
 * The same logical key always produces the same string regardless of the
 * order of object properties, so `{ page: 1, pageSize: 10 }` and
 * `{ pageSize: 10, page: 1 }` map to the same cache entry.
 */
export function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>()

  const stringify = (input: unknown): string => {
    if (input === null) {
      return 'null'
    }

    const valueType = typeof input

    if (valueType === 'number' || valueType === 'boolean') {
      return String(input)
    }

    if (valueType === 'bigint') {
      return `"bigint:${(input as bigint).toString()}"`
    }

    if (valueType === 'string') {
      return JSON.stringify(input)
    }

    if (valueType === 'undefined') {
      return '"undefined"'
    }

    if (valueType === 'function' || valueType === 'symbol') {
      return `"${valueType}"`
    }

    if (Array.isArray(input)) {
      return `[${input.map((entry) => stringify(entry)).join(',')}]`
    }

    if (input instanceof Map) {
      const entries = Array.from(input.entries()).map(
        ([mapKey, mapValue]) => `${stringify(mapKey)}:${stringify(mapValue)}`,
      )
      entries.sort()
      return `{${entries.join(',')}}`
    }

    if (input instanceof Set) {
      const entries = Array.from(input.values()).map((entry) =>
        stringify(entry),
      )
      entries.sort()
      return `[${entries.join(',')}]`
    }

    if (valueType === 'object') {
      const record = input as Record<string, unknown>

      if (seen.has(record)) {
        return '"[Circular]"'
      }
      seen.add(record)

      const entries = Object.keys(record)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${stringify(record[key])}`)

      seen.delete(record)

      return `{${entries.join(',')}}`
    }

    return 'null'
  }

  return stringify(value)
}

export type QueryKey = readonly unknown[]

/**
 * Flattens a nested query key (e.g. `['posts', { page: 1 }]`) into a single
 * stable string. The string is only used as a Map key; callers keep using the
 * structured key in the public API.
 */
export function hashQueryKey(queryKey: QueryKey): string {
  return stableStringify(queryKey)
}

/**
 * Structural prefix check. `fullKey` matches `prefixKey` when every element
 * of the prefix is deeply equal to the corresponding element of the full
 * key. This avoids fragile string-prefix matching on hashed output (e.g.
 * `["posts", ...]` does not start with the string `["posts"]`).
 */
export function keyStartsWith(fullKey: QueryKey, prefixKey: QueryKey): boolean {
  if (prefixKey.length > fullKey.length) {
    return false
  }

  return prefixKey.every((prefixElement, index) =>
    deepEqual(prefixElement, fullKey[index]),
  )
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true
  }

  if (
    typeof left !== 'object' ||
    left === null ||
    typeof right !== 'object' ||
    right === null
  ) {
    return false
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((entry, index) => deepEqual(entry, right[index]))
    )
  }

  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  const rightKeys = Object.keys(rightRecord)

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightRecord, key) &&
        deepEqual(leftRecord[key], rightRecord[key]),
    )
  )
}
