export type Verdict = { ok: true } | { ok: false; message: string };

export type Validator = (value: string) => Verdict;

export const nonEmpty: Validator = (value) =>
    value.trim().length > 0 ? { ok: true } : { ok: false, message: "required" };

export const maxLength =
    (limit: number): Validator =>
    (value) =>
        value.length <= limit
            ? { ok: true }
            : { ok: false, message: `at most ${limit} characters` };

export const runValidators = (
    value: string,
    validators: readonly Validator[],
): string[] =>
    validators.flatMap((validator) => {
        const verdict = validator(value);
        return verdict.ok ? [] : [verdict.message];
    });

export const usernameErrors = (value: string): string[] =>
    runValidators(value, [nonEmpty, maxLength(20)]);
