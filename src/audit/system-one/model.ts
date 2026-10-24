export type BuiltinSystemOneProviderId = "typesafe" | "cloudflare";
export type BuiltinSystemOneModelId = "jev" | "clef" | "clef-flash";
export type SystemOneProviderId =
    | BuiltinSystemOneProviderId
    | `custom-provider:${string}`;
export type SystemOneModelId =
    | BuiltinSystemOneModelId
    | `custom-model:${string}`;
export type SystemOneQuestionType = "noul" | "choice" | "score";
export type SystemOneCapability =
    | "bounded-transport"
    | "question-id-preservation"
    | "strict-json-response"
    | "typed-answers"
    | "usage-accounting";
export type SystemOneJsonValue =
    | string
    | number
    | boolean
    | null
    | SystemOneJsonValue[]
    | { [key: string]: SystemOneJsonValue };
export type SystemOneInstructions =
    | string
    | SystemOneJsonValue[]
    | { [key: string]: SystemOneJsonValue };

export type SystemOneQuestion =
    | {
          type: "noul";
          instructions: SystemOneInstructions;
          criteria?: { true: string; false: string };
      }
    | {
          type: "choice";
          instructions: SystemOneInstructions;
          criteria: Record<string, SystemOneJsonValue>;
      }
    | {
          type: "score";
          instructions: SystemOneInstructions;
          criteria: SystemOneJsonValue[];
      };

export type SystemOneRequest = {
    state:
        | string
        | SystemOneJsonValue[]
        | { [key: string]: SystemOneJsonValue };
    questions: Record<string, SystemOneQuestion>;
};

export type SystemOneAnswer =
    | { type: "noul"; noul: number }
    | {
          type: "choice";
          choice: string;
          probabilities: Record<string, number>;
          confidence: number;
      }
    | {
          type: "score";
          score: number;
          legend: Record<string, SystemOneJsonValue>;
          probabilities: Record<string, number>;
          confidence: number;
      };

export type SystemOneModelDefinition = {
    modelId: SystemOneModelId;
    modelFamily: string;
    modelVersion: string;
};

export type SystemOneAuditIdentity = {
    planId: string;
    snapshotHash: string;
    ruleManifestHash: string;
    scopeId: string;
    contextPlanIds: readonly string[];
    obligationIds: readonly string[];
};

export type SystemOneEvaluationContext = {
    evaluationId: string;
    modelId: SystemOneModelId;
    experimentalOptIn?: boolean;
    usagePhase?: "evaluation" | "conformance";
    audit?: SystemOneAuditIdentity;
};

export type SystemOneUsageUnit =
    | "tokens"
    | "neurons"
    | "credits"
    | "requests"
    | (string & {});
export type SystemOneUsageAttempt = {
    phase: "evaluation" | "conformance";
    attempt: number;
    /** True only when attempt > 1; attempt one is not marked as a retry because one may follow. */
    retry: boolean;
    outcome: "succeeded" | "failed" | "unknown";
    httpStatus: number;
    usage:
        | { unit: SystemOneUsageUnit; input: number; output: number }
        | { unit: "unknown" };
};

export type SystemOneResult = {
    providerId: SystemOneProviderId;
    modelId: SystemOneModelId;
    requestedModel: string;
    reportedModel: string;
    capabilityVersion: string;
    questionIds: readonly string[];
    answers: Record<string, SystemOneAnswer>;
    usage: readonly SystemOneUsageAttempt[];
    hashes: { request: string; state: string; questions: string };
    context: SystemOneEvaluationContext;
};

/** Null request-size caps disable local admission limits; they do not establish upstream capacity. */
export type ModelCapabilities = {
    capabilityVersion: string;
    providerId: SystemOneProviderId;
    modelId: SystemOneModelId;
    modelFamily: string;
    modelVersion: string;
    providerVersion: string;
    supportedQuestionTypes: readonly SystemOneQuestionType[];
    requiredCapabilities: readonly SystemOneCapability[];
    maxQuestions: number | null;
    maxBodyBytes: number | null;
    maxResponseBytes: number;
    maxInputBytes: number | null;
    contextWindowTokens: number | null;
    contextSafetyMarginTokens: number;
    maxStatePlusLongestQuestionTokens?: number | null;
    stateQuestionSafetyMarginTokens?: number;
    modalities: readonly "text"[];
    inputFormats: readonly ("text" | "json")[];
    timeoutMs: number;
    retry: {
        maxAttempts: number;
        statuses: readonly number[];
        initialBackoffMs: number;
        maxBackoffMs: number;
    };
    usage: {
        unit: SystemOneUsageUnit;
        interpretation: "reported-counter-not-coverage";
    };
    conformance: {
        mode: "none" | "diagnostic-only";
        inputCoverage: "not-proven";
    };
    limitations: readonly string[];
    readiness: {
        eligibility: "baseline" | "experimental-opt-in";
        validation: "pending-evidence" | "verified-adapter" | "self-audited";
        reason: string;
    };
};

/** Which provider-reported model names a binding accepts for its requests. */
export type SystemOneResponseModelRule =
    | { match: "exact"; model: string }
    /** Accepts any nonempty name after the prefix, e.g. versions behind a moving alias. */
    | { match: "prefix"; prefix: string };

/** Public configuration evidence; header and credential values never enter an audit plan. */
export type SystemOneProviderDefinitionEvidence = {
    origin: "user-config";
    baseUrl: string;
    headerNames: {
        http: readonly string[];
        environment: readonly string[];
    };
    envKey?: string;
    definitionHash: string;
};

export type SystemOneProviderModelBinding = {
    providerId: SystemOneProviderId;
    modelId: SystemOneModelId;
    requestModel: string;
    responseModel: SystemOneResponseModelRule;
    catalogModel?: string;
    questionIdStrategy: "preserve" | "sequential";
    capabilities: ModelCapabilities;
    definition?: SystemOneProviderDefinitionEvidence;
};
