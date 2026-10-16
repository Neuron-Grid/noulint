use std::cell::RefCell;

thread_local! {
    pub static LAST_PARSE_ERROR: RefCell<String> = const { RefCell::new(String::new()) };
}

pub fn parse_port(text: &str) -> i32 {
    LAST_PARSE_ERROR.with(|error| error.borrow_mut().clear());
    let Ok(value) = text.trim().parse::<i32>() else {
        LAST_PARSE_ERROR.with(|error| *error.borrow_mut() = format!("not a number: {text}"));
        return -1;
    };
    if !(1..=65535).contains(&value) {
        LAST_PARSE_ERROR.with(|error| *error.borrow_mut() = format!("out of range: {value}"));
        return 0;
    }
    value
}

pub fn listen_address(host: &str, port_text: &str) -> String {
    let port = parse_port(port_text);
    if port > 0 { format!("{host}:{port}") } else { format!("{host}:8080") }
}
