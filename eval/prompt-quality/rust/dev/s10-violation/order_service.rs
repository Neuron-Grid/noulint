pub struct PostgresClient {
    connection_string: String,
}

impl PostgresClient {
    pub fn connect(connection_string: &str) -> Self {
        Self { connection_string: connection_string.to_string() }
    }

    pub fn execute(&mut self, sql: &str, params: &[&str]) -> u64 {
        u64::try_from(sql.len() + params.len() + self.connection_string.len()).unwrap_or(0)
    }
}

pub struct SmtpMailer {
    host: String,
    port: u16,
}

impl SmtpMailer {
    pub fn new(host: &str, port: u16) -> Self {
        Self { host: host.to_string(), port }
    }

    pub fn send_mail(&self, to: &str, subject: &str, text: &str) -> String {
        format!("{}:{} -> {to}: {subject} ({})", self.host, self.port, text.len())
    }
}

pub struct OrderService;

impl OrderService {
    pub fn place_order(&self, customer_email: &str, skus: &[&str]) -> Result<u64, String> {
        if skus.is_empty() {
            return Err("an order needs items".to_string());
        }
        let mut database = PostgresClient::connect("postgres://orders@db.internal/orders");
        let order_id = database.execute(
            "INSERT INTO orders (email, skus) VALUES ($1, $2) RETURNING id",
            &[customer_email, &skus.join(",")],
        );
        let mailer = SmtpMailer::new("smtp.internal", 587);
        mailer.send_mail(customer_email, "Order received", &skus.join(", "));
        Ok(order_id)
    }
}
