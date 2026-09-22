type ReviewAnswer = {
    noul: number;
};

export type ReviewResult = {
    answers: Record<string, ReviewAnswer>;
    model: string;
    usage: {
        input_tokens: number;
        output_tokens: number;
    };
};
