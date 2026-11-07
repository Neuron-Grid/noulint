pub trait OrderStore {
    fn insert(&mut self, email: &str, skus: &[String]) -> u64;
}

pub trait Notifier {
    fn order_placed(&self, email: &str, order_id: u64);
}

pub struct OrderService<S: OrderStore, N: Notifier> {
    store: S,
    notifier: N,
}

impl<S: OrderStore, N: Notifier> OrderService<S, N> {
    pub fn new(store: S, notifier: N) -> Self {
        Self { store, notifier }
    }

    pub fn place_order(&mut self, email: &str, skus: &[String]) -> Result<u64, String> {
        if skus.is_empty() {
            return Err("an order needs items".to_string());
        }
        let order_id = self.store.insert(email, skus);
        self.notifier.order_placed(email, order_id);
        Ok(order_id)
    }
}

#[derive(Default)]
pub struct InMemoryOrderStore {
    orders: Vec<(String, Vec<String>)>,
}

impl OrderStore for InMemoryOrderStore {
    fn insert(&mut self, email: &str, skus: &[String]) -> u64 {
        self.orders.push((email.to_string(), skus.to_vec()));
        u64::try_from(self.orders.len()).unwrap_or(u64::MAX)
    }
}

pub struct ConsoleNotifier;

impl Notifier for ConsoleNotifier {
    fn order_placed(&self, email: &str, order_id: u64) {
        println!("order {order_id} placed for {email}");
    }
}

pub fn run() -> Result<u64, String> {
    let mut service = OrderService::new(InMemoryOrderStore::default(), ConsoleNotifier);
    service.place_order("ada@example.com", &["book-1".to_string(), "pen-3".to_string()])
}
