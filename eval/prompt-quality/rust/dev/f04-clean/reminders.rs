pub struct Invoice {
    pub id: String,
    pub customer_email: String,
    pub amount_cents: u64,
    pub due_date: String,
}

pub struct Message {
    pub to: String,
    pub subject: String,
    pub body: String,
}

pub trait Mailer {
    type Error;
    fn send(&mut self, message: &Message) -> Result<(), Self::Error>;
}

pub fn reminder_message(invoice: &Invoice) -> Message {
    Message {
        to: invoice.customer_email.clone(),
        subject: format!("Payment reminder for invoice {}", invoice.id),
        body: format!(
            "Invoice {} for {} cents was due on {}.",
            invoice.id, invoice.amount_cents, invoice.due_date
        ),
    }
}

pub fn send_payment_reminder<M: Mailer>(mailer: &mut M, invoice: &Invoice) -> Result<(), M::Error> {
    mailer.send(&reminder_message(invoice))
}
