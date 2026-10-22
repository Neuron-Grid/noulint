import { compareStrings } from "@/src/audit/coverage/value.ts";

export const sortedUnique = (values: readonly string[]) =>
    [...new Set(values)].toSorted(compareStrings);

export const sameStringSet = (
    left: readonly string[],
    right: readonly string[],
) =>
    left.length === right.length &&
    new Set(left).size === left.length &&
    new Set(right).size === right.length &&
    right.every((value) => left.includes(value));

export const exactSet = (
    expected: readonly string[],
    received: readonly string[],
    subject: string,
) => {
    if (!sameStringSet(expected, received)) {
        throw new Error(`MECE ${subject} do not match the plan.`);
    }
};
