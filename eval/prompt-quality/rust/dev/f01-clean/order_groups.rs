use std::collections::BTreeMap;

pub struct Order {
    pub id: String,
    pub customer_id: String,
    pub total_cents: u64,
}

#[derive(Debug, PartialEq)]
pub struct CustomerOrders {
    pub customer_id: String,
    pub order_ids: Vec<String>,
    pub total_cents: u64,
}

pub fn group_by_customer(orders: &[Order]) -> Vec<CustomerOrders> {
    let mut groups: BTreeMap<&str, (Vec<String>, u64)> = BTreeMap::new();
    for order in orders {
        let group = groups.entry(order.customer_id.as_str()).or_default();
        group.0.push(order.id.clone());
        group.1 = group.1.saturating_add(order.total_cents);
    }
    groups
        .into_iter()
        .map(|(customer_id, (order_ids, total_cents))| CustomerOrders {
            customer_id: customer_id.to_string(),
            order_ids,
            total_cents,
        })
        .collect()
}
