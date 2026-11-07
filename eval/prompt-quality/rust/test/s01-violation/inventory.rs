use std::collections::HashMap;

pub struct StockItem {
    pub sku: String,
    pub on_hand: u32,
    pub cost_cents: u64,
    pub supplier_email: String,
}

#[derive(Clone, Copy)]
pub enum Season {
    Regular,
    Holiday,
}

#[derive(Default)]
pub struct InventoryManager {
    items: HashMap<String, StockItem>,
}

impl InventoryManager {
    pub fn import_csv(&mut self, text: &str) -> usize {
        for line in text.lines().skip(1) {
            let cells: Vec<&str> = line.split(';').collect();
            if let [sku, on_hand, cost, supplier_email] = cells[..] {
                let item = StockItem {
                    sku: sku.to_string(),
                    on_hand: on_hand.parse().unwrap_or(0),
                    cost_cents: cost.parse().unwrap_or(0),
                    supplier_email: supplier_email.to_string(),
                };
                self.items.insert(sku.to_string(), item);
            }
        }
        self.items.len()
    }

    pub fn adjust(&mut self, sku: &str, delta: i64) {
        if let Some(item) = self.items.get_mut(sku) {
            let next = i64::from(item.on_hand).saturating_add(delta).max(0);
            item.on_hand = u32::try_from(next).unwrap_or(u32::MAX);
        }
    }

    pub fn retail_price_cents(&self, sku: &str, season: Season) -> u64 {
        let cost = self.items.get(sku).map_or(0, |item| item.cost_cents);
        let markup_percent = match season {
            Season::Holiday => 160,
            Season::Regular => 140,
        };
        cost.saturating_mul(markup_percent).div_ceil(500) * 5
    }

    pub fn reorder_email(&self, sku: &str) -> Option<String> {
        let item = self.items.get(sku).filter(|item| item.on_hand <= 10)?;
        Some(format!("To: {}\nSubject: Reorder {sku}\n\nPlease ship 50 units of {sku}.", item.supplier_email))
    }
}
