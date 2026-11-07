pub struct Student {
    pub name: String,
    pub scores: Vec<u32>,
    pub average: f64,
    pub letter: char,
}

pub fn honor_roll(students: &mut [Student]) -> Vec<String> {
    for student in students.iter_mut() {
        let mut sum = 0u32;
        for score in &student.scores {
            sum = sum.saturating_add(*score);
        }
        student.average = f64::from(sum) / student.scores.len().max(1) as f64;
    }
    for student in students.iter_mut() {
        student.letter = if student.average >= 90.0 { 'A' } else { 'B' };
    }
    let mut result = Vec::new();
    let mut index = 0;
    let mut found;
    while index < students.len() {
        found = students.get(index).is_some_and(|s| s.letter == 'A');
        if found {
            if let Some(student) = students.get(index) {
                result.push(student.name.clone());
            }
        }
        index += 1;
    }
    result.sort();
    result
}
