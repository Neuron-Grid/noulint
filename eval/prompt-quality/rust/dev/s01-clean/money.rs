use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Currency {
    Eur,
    Usd,
    Jpy,
}

impl Currency {
    const fn decimals(self) -> u32 {
        match self {
            Currency::Eur | Currency::Usd => 2,
            Currency::Jpy => 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Money {
    pub minor_units: i64,
    pub currency: Currency,
}

pub fn add(left: Money, right: Money) -> Option<Money> {
    (left.currency == right.currency).then_some(())?;
    left.minor_units
        .checked_add(right.minor_units)
        .map(|minor_units| Money { minor_units, currency: left.currency })
}

pub fn parse_minor_units(text: &str, currency: Currency) -> Option<Money> {
    let (whole, fraction) = text.split_once('.').unwrap_or((text, ""));
    let places = usize::try_from(currency.decimals()).ok()?;
    let padded = format!("{fraction:0<places$}");
    let digits = format!("{whole}{}", padded.get(..places)?);
    digits.parse().ok().map(|minor_units| Money { minor_units, currency })
}

impl fmt::Display for Money {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let scale = 10_i64.pow(self.currency.decimals());
        let places = usize::try_from(self.currency.decimals()).unwrap_or(0);
        let fraction = self.minor_units.rem_euclid(scale);
        if places == 0 {
            write!(formatter, "{} {:?}", self.minor_units, self.currency)
        } else {
            write!(formatter, "{}.{fraction:0places$} {:?}", self.minor_units.div_euclid(scale), self.currency)
        }
    }
}
