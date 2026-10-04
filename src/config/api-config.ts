export type ApiKeyEnvironmentVariable =
    | "NOULINT_API_KEY"
    | "TYPESAFE_API_KEY";

export const DEFAULT_API_URL = "https://api.typesafe.ai";

const INVALID_API_URL_MESSAGE =
    "Invalid NOULINT_API_URL. Use an absolute HTTPS URL without credentials, query, or fragment.";

export const resolveApiUrl = (apiUrl?: string) => {
    if (apiUrl === undefined) {
        return DEFAULT_API_URL;
    }

    const hasInvalidCharacters =
        /[\s\u0000-\u001f\u007f-\u009f\\]/u.test(apiUrl);
    const hasQueryOrFragment = /[?#]/u.test(apiUrl);
    const hasHttpsAuthority = /^https:\/\//iu.test(apiUrl);
    const hasInvalidApiUrl =
        apiUrl.length === 0 ||
        hasInvalidCharacters ||
        hasQueryOrFragment ||
        !hasHttpsAuthority;

    if (hasInvalidApiUrl) {
        throw new Error(INVALID_API_URL_MESSAGE);
    }

    const authorityAndPath = apiUrl.slice(8);
    const pathStart = authorityAndPath.indexOf("/");
    const authority =
        pathStart === -1
            ? authorityAndPath
            : authorityAndPath.slice(0, pathStart);
    const hasInvalidAuthority =
        authority.length === 0 ||
        authority.includes("@") ||
        authority.endsWith(":");

    if (hasInvalidAuthority) {
        throw new Error(INVALID_API_URL_MESSAGE);
    }

    let parsedUrl: URL;
    try {
        parsedUrl = new URL(apiUrl);
    } catch {
        throw new Error(INVALID_API_URL_MESSAGE);
    }

    if (
        parsedUrl.protocol !== "https:" ||
        !parsedUrl.hostname ||
        parsedUrl.username ||
        parsedUrl.password
    ) {
        throw new Error(INVALID_API_URL_MESSAGE);
    }

    return parsedUrl.href.replace(/\/+$/u, "");
};

export const resolveApiConfig = (environment: NodeJS.ProcessEnv) => {
    const customApiUrl = environment["NOULINT_API_URL"];

    if (customApiUrl !== undefined) {
        return {
            apiKey: environment["NOULINT_API_KEY"]?.trim(),
            apiKeyEnvironmentVariable: "NOULINT_API_KEY" as const,
            apiUrl: resolveApiUrl(customApiUrl),
        };
    }

    if (environment["NOULINT_API_KEY"]?.trim()) {
        throw new Error(
            "Invalid API configuration. NOULINT_API_KEY requires NOULINT_API_URL.",
        );
    }

    return {
        apiKey: environment["TYPESAFE_API_KEY"]?.trim(),
        apiKeyEnvironmentVariable: "TYPESAFE_API_KEY" as const,
        apiUrl: DEFAULT_API_URL,
    };
};
