import type {
    SystemOneAnswer,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";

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

/** Restores canonical question IDs, or reports an incomplete mapping without partial answers. */
export const canonicalAnswersFor = (
    wire: SystemOneWireRequest,
    answers: Readonly<Record<string, SystemOneAnswer>>,
    providerName: string,
) => {
    const entries = wire.ids.map(({ canonical, wire: wireId }) => {
        const answer = answers[wireId];
        return answer === undefined
            ? { ok: false as const }
            : { ok: true as const, entry: [canonical, answer] as const };
    });
    if (entries.some((entry) => !entry.ok))
        return {
            ok: false as const,
            reason: `${providerName} answer mapping was incomplete.`,
        };
    return {
        ok: true as const,
        answers: Object.fromEntries(
            entries.flatMap((entry) => (entry.ok ? [entry.entry] : [])),
        ),
    };
};
