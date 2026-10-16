use std::collections::HashMap;

pub trait Cache<V> {
    fn get(&self, key: &str) -> Option<&V>;
    fn set(&mut self, key: &str, value: V);
}

pub struct MapCache<V> {
    entries: HashMap<String, V>,
}

impl<V> Cache<V> for MapCache<V> {
    fn get(&self, key: &str) -> Option<&V> {
        self.entries.get(key)
    }

    fn set(&mut self, key: &str, value: V) {
        self.entries.insert(key.to_string(), value);
    }
}

pub struct CountingCache<C> {
    inner: C,
    pub hits: std::cell::Cell<u64>,
    pub misses: std::cell::Cell<u64>,
}

impl<V, C: Cache<V>> Cache<V> for CountingCache<C> {
    fn get(&self, key: &str) -> Option<&V> {
        let value = self.inner.get(key);
        let counter = if value.is_some() { &self.hits } else { &self.misses };
        counter.set(counter.get().saturating_add(1));
        value
    }

    fn set(&mut self, key: &str, value: V) {
        self.inner.set(key, value);
    }
}
