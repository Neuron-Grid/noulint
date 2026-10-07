export type ApiKeyEnvironmentVariable =
    | "NOULINT_API_KEY"
    | "TYPESAFE_API_KEY";

export type ClefModel = "clef" | "clef-flash";

export type ReviewProvider =
    | { name: "typesafe"; apiKey?: string; apiUrl?: string }
    | {
          name: "cloudflare";
          accountId?: string;
          apiToken?: string;
          model?: ClefModel;
      };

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
      };

export type CloudflareCredentials = {
    accountId: string;
    apiToken: string;
    model?: ClefModel;
};
