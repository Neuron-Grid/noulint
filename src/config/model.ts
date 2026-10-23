export type ApiKeyEnvironmentVariable = "NOULINT_API_KEY" | "TYPESAFE_API_KEY";

export type ClefModel = "clef" | "clef-flash";

export type CustomProviderConfiguration = {
    base_url: string;
    model: string;
    env_key?: string;
    response_model:
        | { match: "exact"; model: string }
        | { match: "prefix"; prefix: string };
    http_headers: Readonly<Record<string, string>>;
    env_http_headers: Readonly<Record<string, string>>;
    readiness: { eligibility: "baseline" | "experimental-opt-in" };
    context_window_tokens: number;
    context_safety_margin_tokens: number;
    max_input_bytes: number;
    max_state_plus_longest_question_tokens: number;
    state_question_safety_margin_tokens: number;
    max_body_bytes: number;
    max_response_bytes: number;
    max_questions: number | null;
    timeout_ms: number;
};

export type CustomProviderCredentials = {
    bearerToken?: string;
    headers: Readonly<Record<string, string>>;
};

export type CustomReviewProvider = {
    name: "custom";
    id: string;
    model: string;
    definition: CustomProviderConfiguration;
    /** Resolves only this provider's environment references when an audit needs credentials. */
    credentials: () => CustomProviderCredentials;
};

export type ReviewProvider =
    | { name: "typesafe"; apiKey?: string; apiUrl?: string }
    | {
          name: "cloudflare";
          accountId?: string;
          apiToken?: string;
          model?: ClefModel;
      }
    | CustomReviewProvider;

export type ReviewConnectionOptions = {
    apiKey?: string;
    apiKeyEnvironmentVariable?: ApiKeyEnvironmentVariable;
    apiUrl?: string;
    provider?: ReviewProvider;
};

export type ResolvedReviewProvider =
    | {
          name: "typesafe";
          apiKey: string | undefined;
          apiUrl: string;
          apiKeyEnvironmentVariable: ApiKeyEnvironmentVariable;
      }
    | {
          name: "cloudflare";
          accountId: string | undefined;
          apiToken: string | undefined;
          model: ClefModel;
      }
    | CustomReviewProvider;

export type CloudflareCredentials = {
    accountId: string;
    apiToken: string;
    model?: ClefModel;
};
