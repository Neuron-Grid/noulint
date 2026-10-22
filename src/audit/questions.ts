export type NoulQuestion = {
    type: "noul";
    instructions: string;
    criteria?: { true: string; false: string };
};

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
