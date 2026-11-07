pub struct Address {
    pub name: String,
    pub street: String,
    pub city: String,
    pub postcode: String,
}

pub trait OrderRepository {
    fn create(&mut self, customer_id: &str, skus: &[String]) -> String;
    fn cancel(&mut self, order_id: &str);
    fn refund(&mut self, order_id: &str, amount_cents: u64);
    fn find_address(&self, order_id: &str) -> Option<Address>;
    fn update_address(&mut self, order_id: &str, address: Address);
    fn export_csv(&self) -> String;
    fn purge_older_than(&mut self, days: u32) -> usize;
}

pub fn shipping_label(orders: &dyn OrderRepository, order_id: &str) -> Option<String> {
    orders
        .find_address(order_id)
        .map(|address| format!("{}\n{}\n{} {}", address.name, address.street, address.postcode, address.city))
}
