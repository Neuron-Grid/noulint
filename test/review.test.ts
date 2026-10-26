import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { collectReviewInput } from "@/src/adapters/source.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import { runReview } from "@/src/index.ts";
import type { ReviewOutput, ReviewReportLine } from "@/src/reporting/model.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { createClefTestTransport } from "@/test/clef-test-helpers.ts";
import { withTemporaryRepository } from "@/test/git-test-helpers.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";

const cloudflareProvider = {
    name: "cloudflare",
    accountId: "0123456789abcdef0123456789abcdef",
    apiToken: "clef-review-fixture-token",
} as const;

/** Collects every report line a run writes through its injected output. */
const collectOutput = () => {
    const lines: ReviewReportLine[] = [];
    const output: ReviewOutput = (line) => {
        lines.push(line);
    };
    return {
        output,
        text: () => lines.map(({ message }) => message).join("\n"),
    };
};

const expectsApiKey = (
    message: string | undefined,
    apiKeyEnvironmentVariable = "TYPESAFE_API_KEY",
): void => {
    expect(message).toContain(`Missing ${apiKeyEnvironmentVariable}`);
};

const typeSafeFetchFor =
    (probability: number): Fetch =>
    async (_url, init) => {
        const request: { questions: Record<string, NoulQuestion> } = JSON.parse(
            String(init?.body),
        );
        return Response.json({
            answers: Object.fromEntries(
                Object.keys(request.questions).map((id) => [
                    id,
                    { type: "noul", noul: probability },
                ]),
            ),
            model: "jev-1.13.0",
            usage: { input_tokens: 1, output_tokens: 1 },
        });
    };

type LegacyRequest = { url: string; authorization: string | null };

const expectLegacyReviewOutcomes = (
    outcomes: Awaited<ReturnType<typeof runReview>>[],
    requests: LegacyRequest[],
) => {
    expect(outcomes.slice(0, 2)).toEqual([
        { status: "PASS", exitCode: 0 },
        { status: "PASS", exitCode: 0 },
    ]);
    expect(outcomes[2]).toMatchObject({
        status: "ERROR",
        exitCode: 2,
        message:
            "Audit incomplete: 20 obligation(s) in ERROR. Provider evaluation did not complete successfully.",
    });
    const incomplete = outcomes[2];
    if (incomplete?.status !== "ERROR")
        throw new Error("Expected an incomplete MECE audit.");
    expect(incomplete.auditFailure?.certificate).toBe("not-issued");
    expect(requests).toEqual([
        {
            url: "https://api.typesafe.ai/v1/systemone",
            authorization: "Bearer legacy-default-key",
        },
        {
            url: "https://proxy.example/review/v1/systemone",
            authorization: "Bearer legacy-custom-key",
        },
        ...Array.from({ length: 4 }, () => ({
            url: "https://api.typesafe.ai/v1/systemone",
            authorization: "Bearer legacy-default-key",
        })),
    ]);
};

test("public API legacy options keep TypeSafe routing and reject incomplete responses", async () => {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const responses = [
        completeReviewAnswers(),
        completeReviewAnswers(),
        { F01_SHARED_MUTABLE_STATE: { type: "noul", noul: 0.1 } },
    ];
    const fetch: Fetch = async (url, init) => {
        requests.push({
            url,
            authorization: new Headers(init?.headers).get("authorization"),
        });
        return Response.json({
            answers: responses[Math.min(requests.length - 1, 2)],
            model: "jev-1.13.0",
            usage: { input_tokens: 1, output_tokens: 1 },
        });
    };
    const { output } = collectOutput();
    const outcomes = [
        await withTemporaryRepository((cwd) =>
            runReview({
                cwd,
                source: "project",
                apiKey: "legacy-default-key",
                fetch,
                output,
            }),
        ),
        await withTemporaryRepository((cwd) =>
            runReview({
                cwd,
                source: "project",
                apiKey: "legacy-custom-key",
                apiUrl: "https://proxy.example/review/",
                fetch,
                output,
            }),
        ),
        await withTemporaryRepository((cwd) =>
            runReview({
                cwd,
                source: "project",
                apiKey: "legacy-default-key",
                fetch,
                output,
            }),
        ),
    ];
    expectLegacyReviewOutcomes(outcomes, requests);
}, 15_000);

test("programmatic detail limits are validated before input collection", async () => {
    const outcome = await withTemporaryRepository((cwd) =>
        runReview({ cwd, source: "project", details: -1 }),
    );

    expect(outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: "--details requires a non-negative safe integer or all.",
    });
});

test("project source is sent without requiring a diff", async () => {
    const outcome = await withTemporaryRepository((cwd) =>
        runReview({ cwd, source: "project" }),
    );

    expect(outcome.status).toBe("ERROR");
    expectsApiKey(outcome.status === "ERROR" ? outcome.message : undefined);
});

test("deletion-only git diff is sent without source context", async () => {
    const outcome = await withTemporaryRepository((cwd) => {
        rmSync(join(cwd, "tracked.ts"));
        return runReview({ cwd, source: "diff" });
    });

    expect(outcome.status).toBe("ERROR");
    expectsApiKey(outcome.status === "ERROR" ? outcome.message : undefined);
});

test("Cloudflare review rejects changed source before sending the audit", async () => {
    const transport = createClefTestTransport();
    const outcome = await withTemporaryRepository(async (cwd) => {
        mkdirSync(join(cwd, "dist"));
        writeFileSync(join(cwd, "dist", "generated.ts"), "generated();\n");
        // The source changes while the skipped-source warning is reported.
        const output: ReviewOutput = ({ channel }) => {
            if (channel === "warn")
                writeFileSync(
                    join(cwd, "tracked.ts"),
                    "export const tracked = 2;\n",
                );
        };
        return runReview({
            cwd,
            source: "project",
            provider: cloudflareProvider,
            experimentalOptIn: true,
            fetch: transport.fetch,
            output,
        });
    });

    expect(outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: "Review source snapshot changed or was altered.",
    });
    expect(transport.requests).toHaveLength(0);
});

test("review rejects changed membership after the audit", async () => {
    const sent: string[] = [];
    const captured = collectOutput();
    const outcome = await withTemporaryRepository(async (cwd) => {
        // The first provider request adds a file, so the post-audit snapshot differs.
        const fetch: Fetch = async (url, init) => {
            if (sent.length === 0)
                writeFileSync(
                    join(cwd, "added.ts"),
                    "export const added = true;\n",
                );
            sent.push(url);
            return typeSafeFetchFor(0.1)(url, init);
        };
        return runReview({
            cwd,
            source: "project",
            apiKey: "membership-test-key",
            fetch,
            output: captured.output,
        });
    });

    expect(outcome).toMatchObject({
        status: "ERROR",
        exitCode: 2,
        message: "Review source snapshot changed or was altered.",
    });
    if (outcome.status !== "ERROR")
        throw new Error("Expected snapshot failure.");
    expect(outcome.usageAttempts).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(captured.text()).not.toContain("Audit integrity: verified");
    expect(captured.text()).not.toContain("PASS");
    expect(captured.text()).toContain("Overall total provider usage:");
});

test("final snapshot gate runs before any baseline or detail certificate is published", async () => {
    const publishedBundles: Array<readonly MeceCertificate[]> = [];
    const gateChecks: string[] = [];
    const captured = collectOutput();
    const outcome = await withTemporaryRepository((cwd) =>
        runReviewRequest(
            {
                input: collectReviewInput(cwd, "project", {
                    completeContext: true,
                }),
                apiKey: "snapshot-gate-test-key",
                fetch: typeSafeFetchFor(0.95),
                details: 1,
            },
            (bundle) => {
                publishedBundles.push(bundle);
            },
            () => {
                gateChecks.push("checked");
                throw new Error("Snapshot changed before publication.");
            },
            captured.output,
        ),
    );
    expect(outcome).toMatchObject({
        status: "ERROR",
        exitCode: 2,
        message: "Snapshot changed before publication.",
    });
    if (outcome.status !== "ERROR")
        throw new Error("Expected snapshot failure.");
    expect(outcome.usageAttempts).toHaveLength(2);
    expect(gateChecks).toEqual(["checked"]);
    expect(publishedBundles).toHaveLength(0);
    expect(captured.text()).toContain("Overall total provider usage:");
    expect(captured.text()).not.toContain("Audit integrity: verified");
    expect(captured.text()).not.toContain("BLOCK");
    expect(captured.text()).not.toContain("DETAIL");
});

test("rejects a certificate destination inside the Git root when review starts in a subdirectory", async () => {
    const outcome = await withTemporaryRepository((repository) => {
        const subdirectory = join(repository, "nested");
        mkdirSync(subdirectory);
        return runReview({
            cwd: subdirectory,
            source: "project",
            certificatePath: join(repository, "certificate.json"),
            provider: { name: "cloudflare", model: "clef" },
        });
    });

    expect(outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: "Certificate output must be outside the audited repository.",
    });
});

test("a custom endpoint key is required only when content needs sending", async () => {
    const apiUrl = "https://proxy.example/review";
    const noChanges = await withTemporaryRepository((cwd) =>
        runReview({
            cwd,
            source: "diff",
            apiKeyEnvironmentVariable: "NOULINT_API_KEY",
            apiUrl,
        }),
    );

    expect(noChanges.status).toBe("PASS");

    const changed = await withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        return runReview({
            cwd,
            source: "diff",
            apiKeyEnvironmentVariable: "NOULINT_API_KEY",
            apiUrl,
        });
    });

    expect(changed.status).toBe("ERROR");
    expectsApiKey(
        changed.status === "ERROR" ? changed.message : undefined,
        "NOULINT_API_KEY",
    );
});

test("an empty project target is a no-op unless a certificate is requested", async () => {
    const repository = mkdtempSync(join(tmpdir(), "noulint-empty-project-"));
    const certificateDirectory = mkdtempSync(
        join(tmpdir(), "noulint-empty-certificate-"),
    );
    const certificatePath = join(certificateDirectory, "certificate.json");
    const run = (path?: string) => {
        const { output } = collectOutput();
        return runReview({
            cwd: repository,
            source: "project",
            output,
            ...(path === undefined ? {} : { certificatePath: path }),
        });
    };

    try {
        execFileSync("git", ["init", "--quiet"], {
            cwd: repository,
            stdio: "pipe",
        });
        expect(await run()).toEqual({ status: "PASS", exitCode: 0 });
        expect(await run(certificatePath)).toEqual({
            status: "ERROR",
            exitCode: 2,
            message: "Empty audit target: no certificate was produced.",
        });
        expect(existsSync(certificatePath)).toBe(false);
    } finally {
        rmSync(repository, { recursive: true, force: true });
        rmSync(certificateDirectory, { recursive: true, force: true });
    }
});
