export type NoulQuestion = {
    type: "noul";
    instructions: string;
    criteria?: { true: string; false: string };
};

export const isNoulQuestion = (value: unknown): value is NoulQuestion =>
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "noul" &&
    "instructions" in value &&
    typeof value.instructions === "string" &&
    value.instructions.trim().length > 0 &&
    (!Object.hasOwn(value, "criteria") ||
        ("criteria" in value &&
            typeof value.criteria === "object" &&
            value.criteria !== null &&
            "true" in value.criteria &&
            typeof value.criteria.true === "string" &&
            "false" in value.criteria &&
            typeof value.criteria.false === "string"));

type JsonValue =
    | string
    | number
    | boolean
    | null
    | JsonValue[]
    | {
          [key: string]: JsonValue;
      };

export type DecisionInput = {
    state: string | { [key: string]: JsonValue };
    questions: Record<string, NoulQuestion>;
};
