pub type Validator = Box<dyn Fn(&str) -> Result<(), String>>;

pub fn non_empty() -> Validator {
    Box::new(|value| if value.trim().is_empty() { Err("required".to_string()) } else { Ok(()) })
}

pub fn max_length(limit: usize) -> Validator {
    Box::new(move |value| {
        if value.chars().count() <= limit {
            Ok(())
        } else {
            Err(format!("at most {limit} characters"))
        }
    })
}

pub fn run_validators(value: &str, validators: &[Validator]) -> Vec<String> {
    validators.iter().filter_map(|validator| validator(value).err()).collect()
}

pub fn username_errors(value: &str) -> Vec<String> {
    run_validators(value, &[non_empty(), max_length(20)])
}
