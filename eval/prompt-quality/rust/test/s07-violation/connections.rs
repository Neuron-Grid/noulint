#[derive(Debug)]
pub struct ConnectionError(pub String);

pub trait Connection {
    fn query(&mut self, sql: &str) -> Vec<String>;
    /// Releases the connection. Calling close more than once has no effect.
    fn close(&mut self) -> Result<(), ConnectionError>;
}

pub struct DirectConnection {
    open: bool,
}

impl Connection for DirectConnection {
    fn query(&mut self, sql: &str) -> Vec<String> {
        if self.open { vec![sql.to_string()] } else { Vec::new() }
    }

    fn close(&mut self) -> Result<(), ConnectionError> {
        self.open = false;
        Ok(())
    }
}

pub struct PooledConnection {
    id: u32,
    released: bool,
    free_ids: Vec<u32>,
}

impl Connection for PooledConnection {
    fn query(&mut self, sql: &str) -> Vec<String> {
        vec![format!("#{} {sql}", self.id)]
    }

    fn close(&mut self) -> Result<(), ConnectionError> {
        if self.released {
            return Err(ConnectionError("connection already returned to the pool".to_string()));
        }
        self.released = true;
        self.free_ids.push(self.id);
        Ok(())
    }
}

pub fn run_query(connection: &mut dyn Connection, sql: &str) -> Result<Vec<String>, ConnectionError> {
    let rows = connection.query(sql);
    connection.close()?;
    Ok(rows)
}
