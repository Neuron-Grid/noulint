#[derive(Debug, PartialEq)]
pub enum Token {
    Number(f64),
    Symbol(char),
}

pub fn tokenize(source: &str) -> Vec<Token> {
    let chars: Vec<char> = source.chars().collect();
    let mut tokens = Vec::new();
    let mut position = 0;
    while let Some(&current) = chars.get(position) {
        let end = chars
            .iter()
            .skip(position)
            .position(|c| !(c.is_ascii_digit() || *c == '.'))
            .map_or(chars.len(), |offset| position + offset);
        if end > position {
            let text: String = chars.get(position..end).map(|s| s.iter().collect()).unwrap_or_default();
            if let Ok(value) = text.parse() {
                tokens.push(Token::Number(value));
            }
            position = end;
            continue;
        }
        if "+-*/()".contains(current) {
            tokens.push(Token::Symbol(current));
        }
        position += 1;
    }
    tokens
}
