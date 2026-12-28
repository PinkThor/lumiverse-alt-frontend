import { useEffect, useRef, useState } from 'preact/hooks'

type Listener = () => void

export interface Store<T extends object> {
  get(): T
  set(patch: Partial<T> | ((state: T) => Partial<T>)): void
  replace(next: T): void
  subscribe(listener: Listener): () => void
}

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial
  const listeners = new Set<Listener>()

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (err) {
        console.error('[store] listener failed', err)
      }
    }
  }

  return {
    get: () => state,
    set(patch) {
      const partial = typeof patch === 'function' ? patch(state) : patch
      if (!partial) return
      let changed = false
      for (const key of Object.keys(partial) as (keyof T)[]) {
        if (!Object.is(state[key], partial[key])) {
          changed = true
          break
        }
      }
      if (!changed) return
      state = { ...state, ...partial }
      notify()
    },
    replace(next) {
      state = next
      notify()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** Subscribe a component to selected state. Selectors must return primitives or stable references. */
export function useStore<T extends object, U>(store: Store<T>, selector: (state: T) => U): U {
  const [, setTick] = useState(0)
  const selectorRef = useRef(selector)
  selectorRef.current = selector
  const valueRef = useRef<U>(selector(store.get()))

  useEffect(() => {
    let mounted = true
    const unsubscribe = store.subscribe(() => {
      if (!mounted) return
      const next = selectorRef.current(store.get())
      if (!Object.is(next, valueRef.current)) {
        valueRef.current = next
        setTick((n) => n + 1)
      }
    })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [store])

  const next = selector(store.get())
  if (!Object.is(next, valueRef.current)) valueRef.current = next
  return next
}
