import type {
    SystemOneAnswer,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";

/** A canonical request as sent on the wire, with each canonical question ID paired to its wire ID. */
export type SystemOneWireRequest = {
    request: SystemOneRequest;
    ids: readonly { canonical: string; wire: string }[];
};

/** Maps canonical question IDs to the binding's wire IDs; `preserve` sends them unchanged. */
export const wireRequestFor = (
    request: SystemOneRequest,
    strategy: SystemOneProviderModelBinding["questionIdStrategy"],
): SystemOneWireRequest => {
    const ids = Object.keys(request.questions).map((canonical, index) => ({
        canonical,
        wire: strategy === "sequential" ? `q${index}` : canonical,
    }));
    const questions =
        strategy === "sequential"
            ? Object.fromEntries(
                  Object.values(request.questions).map((question, index) => [
                      `q${index}`,
                      question,
                  ]),
              )
            : request.questions;
    return { request: { state: request.state, questions }, ids };
};

/** The JSON body every System One binding posts: its request model, state, and wire questions. */
export const wireBodyFor = (
    binding: Pick<SystemOneProviderModelBinding, "requestModel">,
    wire: SystemOneWireRequest,
) =>
    JSON.stringify({
        model: binding.requestModel,
        state: wire.request.state,
        questions: wire.request.questions,
    });

/** Restores canonical question IDs; a missing wire answer fails closed. */
export const canonicalAnswersFor = (
    wire: SystemOneWireRequest,
    answers: Readonly<Record<string, SystemOneAnswer>>,
    providerName: string,
) =>
    Object.fromEntries(
        wire.ids.map(({ canonical, wire: wireId }) => {
            const answer = answers[wireId];
            if (answer === undefined)
                throw new Error(
                    `${providerName} answer mapping was incomplete.`,
                );
            return [canonical, answer] as const;
        }),
    );
