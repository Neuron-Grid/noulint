export interface Cache<V> {
    get(key: string): V | undefined;
    set(key: string, value: V): void;
}

export class MapCache<V> implements Cache<V> {
    private readonly entries = new Map<string, V>();

    get(key: string): V | undefined {
        return this.entries.get(key);
    }

    set(key: string, value: V): void {
        this.entries.set(key, value);
    }
}

export class CountingCache<V> implements Cache<V> {
    hits = 0;
    misses = 0;

    constructor(private readonly inner: Cache<V>) {}

    get(key: string): V | undefined {
        const value = this.inner.get(key);
        if (value === undefined) this.misses += 1;
        else this.hits += 1;
        return value;
    }

    set(key: string, value: V): void {
        this.inner.set(key, value);
    }
}
