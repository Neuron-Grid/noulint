import {
    assignedTo,
    type ContextRecord,
    classify,
    compare,
    digest,
    type Evaluation,
    nonblankString,
    type Partition,
    pairKey,
    type RequestRecord,
    sameSet,
} from "@/scripts/certificate-verification/verification-shared.ts";
import type {
    ContextPartitionPlan,
    MeceCertificate,
} from "@/src/audit/mece.ts";

const requestLocationIssues = (
    request: RequestRecord,
    planId: string,
    located: { plan: ContextPartitionPlan; partition: Partition } | undefined,
) => {
    const id = `request:${digest({
        planId,
        partitionPlanId: request.partitionPlanId,
        partitionId: request.partitionId,
        obligationIds: request.obligationIds,
        contextPlanIds: request.contextPlanIds,
    })}`;
    return [
        ...(request.id === id ? [] : [`request ID differs: ${request.id}`]),
        ...(located !== undefined &&
        located.plan.id === request.partitionPlanId &&
        located.plan.scopeId === request.scopeId &&
        located.partition.stateHash === request.stateHash
            ? []
            : [`request ${request.id} is not bound to its partition`]),
    ];
};

/** Each request must be bound to its partition state and hash exactly its answers. */
export const requestIssues = (certificate: MeceCertificate) => {
    const contextByObligation = new Map(
        certificate.contextPlans.map(({ obligationId, id }) => [
            obligationId,
            id,
        ]),
    );
    const evaluationsByRequest = Map.groupBy(
        certificate.evaluations,
        ({ requestId }) => requestId,
    );
    const partitionById = new Map(
        certificate.partitionPlans.flatMap((plan) =>
            plan.partitions.map((partition) => [
                partition.id,
                { plan, partition },
            ]),
        ),
    );
    return certificate.requests.flatMap((request) => {
        const located = partitionById.get(request.partitionId);
        const contexts = request.obligationIds.map((id) =>
            contextByObligation.get(id),
        );
        const answers = (evaluationsByRequest.get(request.id) ?? [])
            .flatMap((evaluation: Evaluation) =>
                evaluation.questionState === "answered"
                    ? [
                          {
                              questionId: evaluation.questionId,
                              probability: evaluation.probability,
                          },
                      ]
                    : [],
            )
            .toSorted((left, right) =>
                compare(left.questionId, right.questionId),
            );
        return [
            ...requestLocationIssues(request, certificate.planId, located),
            ...(contexts.every((id) => id !== undefined) &&
            sameSet(contexts, request.contextPlanIds)
                ? []
                : [
                      `request ${request.id} context plans differ from its obligations`,
                  ]),
            ...(digest(answers) === request.responseHash
                ? []
                : [`request ${request.id} response hash differs`]),
        ];
    });
};

/** Each partition must be asked exactly the obligations assigned to it, once. */
export const partitionAskIssues = (certificate: MeceCertificate) =>
    certificate.partitionPlans.flatMap((plan) =>
        plan.partitions.flatMap((partition) => {
            const expected = plan.obligationIds.filter((obligationId) =>
                assignedTo(plan, obligationId).includes(partition.id),
            );
            const asked = certificate.requests
                .filter(({ partitionId }) => partitionId === partition.id)
                .flatMap(({ obligationIds }) => obligationIds);
            return sameSet(expected, asked)
                ? []
                : [
                      `partition ${partition.id} does not ask its obligations once`,
                  ];
        }),
    );

const providerBindingMatches = (
    evaluation: Evaluation,
    context: ContextRecord | undefined,
) =>
    context !== undefined &&
    evaluation.questionState === "answered" &&
    nonblankString(evaluation.evidence.requestedModel) &&
    nonblankString(evaluation.evidence.reportedModel) &&
    (["providerId", "modelId", "capabilityVersion"] as const).every((key) => {
        const value = context.binding[key];
        return nonblankString(value) && evaluation.evidence[key] === value;
    });

const requestHashesMatch = (evaluation: Evaluation, request: RequestRecord) => {
    const hashes = evaluation.evidence.hashes;
    return (
        Object.values(hashes).every(
            (value) =>
                typeof value === "string" && /^[a-f0-9]{64}$/u.test(value),
        ) &&
        digest(hashes) ===
            digest({
                request: request.requestHash,
                state: request.stateHash,
                questions: request.questionSetHash,
            })
    );
};

/** Each evaluation must be an answered, classified result bound to its request. */
const evaluationBindingIssues = (certificate: MeceCertificate) => {
    const obligationById = new Map(
        certificate.obligations.map((obligation) => [
            obligation.id,
            obligation,
        ]),
    );
    const questionById = new Map(
        certificate.questionDefinitions.map((question) => [
            question.id,
            question,
        ]),
    );
    const contextByObligation = new Map(
        certificate.contextPlans.map((context) => [
            context.obligationId,
            context,
        ]),
    );
    const requestById = new Map(
        certificate.requests.map((request) => [request.id, request]),
    );
    return certificate.evaluations.flatMap((evaluation) => {
        const request = requestById.get(evaluation.requestId);
        const obligation = obligationById.get(evaluation.obligationId);
        const context = contextByObligation.get(evaluation.obligationId);
        const question = questionById.get(evaluation.questionId);
        return evaluation.questionState !== "answered" ||
            obligation === undefined ||
            question === undefined ||
            evaluation.questionId !== obligation.questionId ||
            evaluation.evidence.questionHash !== question.hash ||
            !Number.isFinite(evaluation.probability) ||
            evaluation.probability < 0 ||
            evaluation.probability > 1 ||
            evaluation.status !== classify(evaluation.probability) ||
            request === undefined ||
            request.partitionPlanId !== evaluation.partitionPlanId ||
            request.partitionId !== evaluation.partitionId ||
            !request.obligationIds.includes(evaluation.obligationId) ||
            !request.contextPlanIds.includes(evaluation.contextPlanId) ||
            context?.id !== evaluation.contextPlanId ||
            !providerBindingMatches(evaluation, context) ||
            !requestHashesMatch(evaluation, request)
            ? [
                  `evaluation ${evaluation.obligationId} in ${evaluation.partitionId} is invalid or unbound`,
              ]
            : [];
    });
};

export const verifyEvaluations = (certificate: MeceCertificate) => {
    const planned = certificate.partitionPlans.flatMap((plan) =>
        plan.obligationIds.flatMap((obligationId) =>
            assignedTo(plan, obligationId).map((partitionId) =>
                pairKey(obligationId, partitionId),
            ),
        ),
    );
    const evaluated = certificate.evaluations.map(
        ({ obligationId, partitionId }) => pairKey(obligationId, partitionId),
    );
    return [
        ...(sameSet(planned, evaluated)
            ? []
            : ["evaluations do not match planned obligation-partition pairs"]),
        ...requestIssues(certificate),
        ...partitionAskIssues(certificate),
        ...evaluationBindingIssues(certificate),
    ];
};

/** One obligation's result must be the maximum over its answered assigned partitions. */
const aggregationResultIssues = (
    certificate: MeceCertificate,
    result: MeceCertificate["aggregation"]["results"][number],
) => {
    const plan = certificate.partitionPlans.find(
        ({ id }) => id === result.partitionPlanId,
    );
    if (plan === undefined)
        return [`aggregation ${result.obligationId} has no plan`];
    const assigned = assignedTo(plan, result.obligationId);
    const assignedPartitions = plan.partitions.filter(({ id }) =>
        assigned.includes(id),
    );
    const answered = assignedPartitions.flatMap((partition) => {
        const evaluation = certificate.evaluations.find(
            (item) =>
                item.obligationId === result.obligationId &&
                item.partitionId === partition.id,
        );
        return evaluation?.questionState === "answered"
            ? [
                  {
                      partitionId: partition.id,
                      requestId: evaluation.requestId,
                      probability: evaluation.probability,
                      status: evaluation.status,
                  },
              ]
            : [];
    });
    const maximum = Math.max(...answered.map((item) => item.probability));
    return answered.length !== assignedPartitions.length ||
        answered.length === 0 ||
        result.probability !== maximum ||
        result.status !== classify(maximum) ||
        result.partitionCount !== answered.length ||
        digest(result.decisivePartitionIds) !==
            digest(
                answered
                    .filter((item) => item.probability === maximum)
                    .map(({ partitionId }) => partitionId),
            ) ||
        digest(answered) !== result.partitionResultsHash
        ? [`aggregation ${result.obligationId} differs`]
        : [];
};

export const verifyAggregation = (certificate: MeceCertificate) => {
    const results = certificate.aggregation.results;
    return [
        ...results.flatMap((result) =>
            aggregationResultIssues(certificate, result),
        ),
        ...(digest(results) === certificate.aggregation.hash
            ? []
            : ["aggregation hash differs"]),
    ];
};
