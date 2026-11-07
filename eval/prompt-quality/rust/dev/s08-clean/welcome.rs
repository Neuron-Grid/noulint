#[derive(Clone, Copy)]
pub enum Locale {
    En,
    De,
    Ja,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Plan {
    Free,
    Pro,
}

pub struct Recipient {
    pub display_name: String,
    pub locale: Locale,
    pub plan: Plan,
}

pub fn welcome_message(recipient: &Recipient) -> String {
    let greeting = match recipient.locale {
        Locale::En => "Welcome",
        Locale::De => "Willkommen",
        Locale::Ja => "ようこそ",
    };
    let plan_note = if recipient.plan == Plan::Pro { " Your Pro features are active." } else { "" };
    format!("{greeting}, {}!{plan_note}", recipient.display_name)
}
