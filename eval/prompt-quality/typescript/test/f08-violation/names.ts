export const uniqueNames = (input: string[]): string[] => {
    const work = input;
    let changed = true;
    while (changed) {
        changed = false;
        for (let index = 0; index < work.length; index += 1) {
            const trimmed = (work[index] ?? "").trim().toLowerCase();
            if (work[index] !== trimmed) {
                work[index] = trimmed;
                changed = true;
            }
            const duplicate = work.indexOf(trimmed);
            if (duplicate !== index) {
                work.splice(index, 1);
                index -= 1;
                changed = true;
            }
        }
    }
    work.sort((left, right) => left.localeCompare(right));
    return work;
};
