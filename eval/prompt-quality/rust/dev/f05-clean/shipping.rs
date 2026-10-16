#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Zone {
    Domestic,
    Neighbor,
    Overseas,
}

const MINIMUM_CENTS: u64 = 300;

const fn rate_cents_per_kg(zone: Zone) -> u64 {
    match zone {
        Zone::Domestic => 450,
        Zone::Neighbor => 900,
        Zone::Overseas => 2100,
    }
}

pub fn shipping_cost(weight_grams: u64, zone: Zone) -> u64 {
    let cost = weight_grams.saturating_mul(rate_cents_per_kg(zone)).div_ceil(1000);
    cost.max(MINIMUM_CENTS)
}

pub fn cheapest_zone(weight_grams: u64, zones: &[Zone]) -> Option<Zone> {
    zones.iter().copied().min_by_key(|zone| shipping_cost(weight_grams, *zone))
}
