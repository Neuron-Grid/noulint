import { expect, spyOn } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type ReviewOptions, runReview } from "@/src/index.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

export const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
export const TYPESAFE_KEY = "provider-selection-typesafe-fixture-key";
export const CLOUDFLARE_TOKEN = "provider-selection-cloudflare-fixture-token";

export type RecordedRequest = {
    url: string;
    authorization: string | null;
    body: string;
};

export const requestBody = (request: RecordedRequest) =>
    JSON.parse(request.body);

export const successfulResponse = (
    request: RecordedRequest,
    probability = 0.1,
) => {
    const body = requestBody(request);
    if (typeof body.model !== "string")
        throw new Error("Expected the pinned request model.");
    const answers = Object.fromEntries(
        Object.keys(body.questions).map((id) => [
            id,
            { type: "noul", noul: probability },
        ]),
    );
    const result = {
        model: body.model,
        answers,
        usage: { input_tokens: 7, output_tokens: 3 },
    };
    return request.url.includes("/ai/run/")
        ? Response.json({ success: true, errors: [], messages: [], result })
        : Response.json(result);
};

export const captureHttp = (
    responseFor: (
        index: number,
        request: RecordedRequest,
    ) => Response | Promise<Response> = (_index, request) =>
        successfulResponse(request),
    onRequest?: () => void,
) => {
    const requests: RecordedRequest[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
            async (
                input: Parameters<typeof globalThis.fetch>[0],
                init?: RequestInit,
            ) => {
                const request = {
                    url: String(input),
                    authorization: new Headers(init?.headers).get(
                        "authorization",
                    ),
                    body: String(init?.body),
                };
                requests.push(request);
                onRequest?.();
                return responseFor(requests.length - 1, request);
            },
            { preconnect: globalThis.fetch.preconnect },
        ),
    );

    return { requests, restore: () => fetch.mockRestore() };
};

export const captureConsoleMessages = (
    channel: "log" | "warn" | "error",
    events?: string[],
) => {
    const messages: string[] = [];
    const output = spyOn(console, channel).mockImplementation((message) => {
        messages.push(String(message));
        events?.push(channel === "warn" ? "warning" : channel);
    });

    return { messages, restore: () => output.mockRestore() };
};

export const captureWarnings = (events?: string[]) =>
    captureConsoleMessages("warn", events);

export const expectCloudflareRequests = (
    requests: readonly RecordedRequest[],
    model: "clef" | "clef-flash",
    expectedCount: number,
) => {
    expect(requests).toHaveLength(expectedCount);
    for (const request of requests) {
        expect(request.url).toBe(
            `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/@cf/cloudflare/${model}`,
        );
        expect(request.authorization).toBe(`Bearer ${CLOUDFLARE_TOKEN}`);
        const body = requestBody(request);
        expect(body.model).toBe(model);
        expect(typeof body.state).toBe("object");
        expect(body.state).not.toBeNull();
        const questionIds = Object.keys(body.questions);
        expect(questionIds.length).toBeGreaterThan(0);
        expect(questionIds.length).toBeLessThanOrEqual(64);
        expect(questionIds).toEqual(questionIds.map((_, index) => `q${index}`));
    }
};

export const prepareReviewSource = (
    cwd: string,
    source: ReviewOptions["source"],
) => {
    if (source === "project") {
        mkdirSync(join(cwd, "src", "app"), { recursive: true });
        mkdirSync(join(cwd, "src", "server"), { recursive: true });
        mkdirSync(join(cwd, "tools"), { recursive: true });
        writeFileSync(
            join(cwd, "src", "app", "page.ts"),
            "export const page = true;\n",
        );
        writeFileSync(
            join(cwd, "src", "server", "index.ts"),
            "export const server = true;\n",
        );
        writeFileSync(
            join(cwd, "tools", "check.ts"),
            "export const check = true;\n",
        );
        return;
    }

    writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
    if (source === "staged") {
        runGit(cwd, ["add", "tracked.ts"]);
    }
};

export const runReviewInTemporaryRepository = (
    source: ReviewOptions["source"],
    connectionOptions: Pick<
        ReviewOptions,
        | "apiKey"
        | "apiKeyEnvironmentVariable"
        | "apiUrl"
        | "provider"
        | "experimentalOptIn"
    > = {},
    details?: ReviewOptions["details"],
) =>
    withTemporaryRepository((cwd) => {
        prepareReviewSource(cwd, source);
        return runReview({
            cwd,
            source,
            ...connectionOptions,
            ...(details === undefined ? {} : { details }),
        });
    });
