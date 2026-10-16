export type Student = {
    name: string;
    scores: number[];
    average: number;
    letter: string;
};

export const honorRoll = (students: Student[]): string[] => {
    for (const student of students) {
        let sum = 0;
        for (const score of student.scores) sum += score;
        student.average = sum / Math.max(1, student.scores.length);
    }
    for (const student of students) {
        student.letter = student.average >= 90 ? "A" : "B";
    }
    const result: string[] = [];
    let index = 0;
    let found = false;
    while (index < students.length) {
        const current = students[index];
        found = current?.letter === "A";
        if (found) result.push(current?.name ?? "");
        index += 1;
    }
    result.sort((left, right) => left.localeCompare(right));
    return result;
};
