use std::sync::{PoisonError, RwLock};

#[derive(Clone)]
pub struct Tenant {
    pub id: String,
    pub currency: String,
    pub markup_percent: u64,
}

pub struct Product {
    pub sku: String,
    pub base_cents: u64,
}

static CURRENT_TENANT: RwLock<Option<Tenant>> = RwLock::new(None);

pub fn set_tenant(tenant: Tenant) {
    *CURRENT_TENANT.write().unwrap_or_else(PoisonError::into_inner) = Some(tenant);
}

fn markup_percent() -> u64 {
    CURRENT_TENANT.read().unwrap_or_else(PoisonError::into_inner).as_ref().map_or(0, |t| t.markup_percent)
}

pub fn price_for(product: &Product) -> u64 {
    product.base_cents.saturating_mul(100 + markup_percent()) / 100
}

pub fn price_label(product: &Product) -> String {
    let tenant = CURRENT_TENANT.read().unwrap_or_else(PoisonError::into_inner);
    let currency = tenant.as_ref().map_or("USD", |t| t.currency.as_str());
    format!("{} {currency}", price_for(product))
}

pub fn catalog_labels(products: &[Product]) -> Vec<String> {
    products.iter().map(|product| format!("{}: {}", product.sku, price_label(product))).collect()
}
