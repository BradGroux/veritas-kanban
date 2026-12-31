use super::*;

fn input(data: &[u8]) -> Result<&str, Error> {
    let data = data.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(data);
    std::str::from_utf8(data)
        .ok()
        .filter(|text| !text.contains('\0'))
        .ok_or(Error("Choose a UTF-8 text file."))
}

pub(super) fn lines(data: &[u8], result: &mut Excerpt, remaining: &mut usize) -> Result<(), Error> {
    let text = input(data)?;
    let mut chars = text.char_indices().peekable();
    let mut start = 0;
    let mut line = 1;
    while let Some((i, c)) = chars.next() {
        if !matches!(
            c,
            '\r' | '\n'
                | '\x0b'
                | '\x0c'
                | '\x1c'
                | '\x1d'
                | '\x1e'
                | '\u{0085}'
                | '\u{2028}'
                | '\u{2029}'
        ) {
            continue;
        }
        if i > start {
            result.add(format!("Line {line}"), &text[start..i], remaining)?;
        }
        start = i + c.len_utf8();
        if c == '\r'
            && let Some(n) = chars.next_if(|(_, c)| *c == '\n')
        {
            start = n.0 + 1;
        }
        line += 1;
    }
    if start < text.len() {
        result.add(format!("Line {line}"), &text[start..], remaining)?;
    }
    Ok(())
}

#[derive(PartialEq, Eq)]
enum State {
    Unquoted,
    Quoted,
    Closed,
}

pub(super) fn csv(data: &[u8], result: &mut Excerpt, remaining: &mut usize) -> Result<(), Error> {
    let mut chars = input(data)?.chars().peekable();
    let mut state = State::Unquoted;
    let mut row = Vec::new();
    let mut field = String::new();
    let mut number = 1;
    while let Some(c) = chars.next() {
        if state == State::Quoted {
            if c != '"' {
                field.push(c);
            } else if chars.next_if_eq(&'"').is_some() {
                field.push('"');
            } else {
                state = State::Closed;
            }
            continue;
        }
        match c {
            ',' => {
                row.push(std::mem::take(&mut field));
                state = State::Unquoted;
            }
            '\r' | '\n' => {
                if c == '\r' {
                    chars.next_if_eq(&'\n');
                }
                if !row.is_empty() || !field.is_empty() || state == State::Closed {
                    row.push(std::mem::take(&mut field));
                    record(result, remaining, number, &row)?;
                    row.clear();
                }
                state = State::Unquoted;
                number += 1;
            }
            '"' if field.is_empty() && state == State::Unquoted => state = State::Quoted,
            _ if state == State::Closed => return Err(Error("Check CSV quoting.")),
            _ => field.push(c),
        }
        if row.len() > TEXT_LIMIT {
            return Err(Error("Too much text. Choose a smaller section."));
        }
    }
    if state == State::Quoted {
        return Err(Error("Close the quoted CSV field."));
    }
    if !row.is_empty() || !field.is_empty() || state == State::Closed {
        row.push(field);
        record(result, remaining, number, &row)?;
    }
    Ok(())
}

fn record(
    result: &mut Excerpt,
    remaining: &mut usize,
    number: usize,
    fields: &[String],
) -> Result<(), Error> {
    let mut row = String::from("[");
    for (i, field) in fields.iter().enumerate() {
        if i > 0 {
            row.push_str(", ");
        }
        row.push_str(
            &serde_json::to_string(field).map_err(|_| Error("Choose a UTF-8 text file."))?,
        );
        if row.len() > TEXT_LIMIT * 4 {
            return Err(Error("Too much text. Choose a smaller section."));
        }
    }
    row.push(']');
    result.add(format!("Record {number}"), &row, remaining)
}
