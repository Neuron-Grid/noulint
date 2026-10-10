import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    publishCertificates,
    resolveCertificatePath,
} from "@/src/review/certificate.ts";
import {
    createMeceCertificate,
    createMeceEvaluation,
    createMecePlan,
    meceEvaluationContext,
} from "@/src/review/mece.ts";
import { SYSTEM_ONE_PROVIDER_MODEL_BINDINGS } from "@/src/review/providers/system-one-catalog.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type { SystemOneResult } from "@/src/type/review/system-one.ts";

const binding = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS[0];

const createCertificate = () => {
    const path = "src/a.ts";
    const content = "export const value = 1;\n";
    const input: ReviewInput = {
        source: "project",
        labels: {
            change: "project",
            noChanges: "No changes.",
            noReviewableChanges: "No reviewable files.",
            noDiff: "No diff.",
        },
        changedPaths: [path],
        reviewablePaths: [path],
        diff: "",
        sourceContext: [{ path, content, truncated: false }],
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
    const plan = createMecePlan(input, binding);
    const evaluations = plan.requests.flatMap((request) => {
        const result: SystemOneResult = {
            providerId: plan.binding.providerId,
            modelId: plan.binding.modelId,
            requestedModel: plan.binding.requestModel,
            reportedModel: plan.binding.responseModel,
            capabilityVersion: plan.binding.capabilities.capabilityVersion,
            questionIds: Object.keys(request.request.questions),
            answers: Object.fromEntries(
                Object.keys(request.request.questions).map((id) => [
                    id,
                    { type: "noul" as const, noul: 0.1 },
                ]),
            ),
            usage: [
                {
                    phase: "evaluation",
                    attempt: 1,
                    retry: false,
                    outcome: "succeeded",
                    httpStatus: 200,
                    usage: { unit: "tokens", input: 20, output: 2 },
                },
            ],
            hashes: request.hashes,
            context: meceEvaluationContext(plan, request),
        };
        return createMeceEvaluation(plan, request, result);
    });
    return createMeceCertificate(plan, evaluations);
};

const certificate = createCertificate();

const withTemporaryDirectory = (run: (directory: string) => void) => {
    const directory = fs.mkdtempSync(
        join(tmpdir(), "noulint-certificate-test-"),
    );
    try {
        run(directory);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
};

test("publishes a new validated certificate bundle", () => {
    withTemporaryDirectory((directory) => {
        const output = join(directory, "certificate.json");

        let snapshotChecks = 0;
        expect(
            publishCertificates(output, [certificate], () => {
                snapshotChecks += 1;
            }),
        ).toBe("published");
        expect(snapshotChecks).toBe(2);
        const contents = fs.readFileSync(output, "utf8");
        expect(contents).toContain('"kind": "noulint-mece-certificates"');
        expect(contents).toContain(
            `"certificateHash": "${certificate.certificateHash}"`,
        );
        expect(contents).toContain('"bundleHash":');
    });
});

test("never overwrites an existing certificate destination", () => {
    withTemporaryDirectory((directory) => {
        const output = join(directory, "certificate.json");
        fs.writeFileSync(output, "preserve this file\n");

        expect(() =>
            publishCertificates(output, [certificate], () => {}),
        ).toThrow();
        expect(fs.readFileSync(output, "utf8")).toBe("preserve this file\n");
    });
});

test("rejects a certificate destination whose existing parent symlink resolves into the repository", () => {
    withTemporaryDirectory((directory) => {
        const repository = join(directory, "repository");
        const alias = join(directory, "repository-alias");
        fs.mkdirSync(repository);
        fs.symlinkSync(repository, alias, "dir");

        expect(() =>
            resolveCertificatePath(repository, join(alias, "certificate.json")),
        ).toThrow("Certificate output must be outside the audited repository.");
    });
});

test("does not publish when the final snapshot gate fails", () => {
    withTemporaryDirectory((directory) => {
        const output = join(directory, "certificate.json");

        expect(() =>
            publishCertificates(output, [certificate], () => {
                throw new Error("snapshot changed");
            }),
        ).toThrow("snapshot changed");
        expect(fs.existsSync(output)).toBe(false);
    });
});

test("rolls back a linked certificate when the post-link snapshot gate fails", () => {
    withTemporaryDirectory((directory) => {
        const output = join(directory, "certificate.json");
        const source = join(directory, "source.ts");
        fs.writeFileSync(source, "before\n");
        const originalLink = fs.linkSync;
        const link = spyOn(fs, "linkSync").mockImplementation(
            (sourcePath, outputPath) => {
                originalLink(sourcePath, outputPath);
                fs.writeFileSync(source, "after\n");
            },
        );
        let snapshotChecks = 0;
        let artifactVisibleAtPostLinkCheck = false;

        try {
            expect(() =>
                publishCertificates(output, [certificate], () => {
                    snapshotChecks += 1;
                    if (snapshotChecks === 2) {
                        artifactVisibleAtPostLinkCheck = fs.existsSync(output);
                    }
                    if (fs.readFileSync(source, "utf8") !== "before\n") {
                        throw new Error("snapshot changed");
                    }
                }),
            ).toThrow("snapshot changed");
        } finally {
            link.mockRestore();
        }

        expect(snapshotChecks).toBe(2);
        expect(artifactVisibleAtPostLinkCheck).toBe(true);
        expect(fs.existsSync(output)).toBe(false);
    });
});

test("does not remove a replacement destination when post-link rollback is needed", () => {
    withTemporaryDirectory((directory) => {
        const output = join(directory, "certificate.json");
        let snapshotChecks = 0;

        expect(() =>
            publishCertificates(output, [certificate], () => {
                snapshotChecks += 1;
                if (snapshotChecks === 2) {
                    fs.unlinkSync(output);
                    fs.writeFileSync(output, "third-party replacement\n");
                    throw new Error("snapshot changed");
                }
            }),
        ).toThrow(
            "Certificate publication rollback refused: destination identity changed after linking.",
        );
        expect(fs.readFileSync(output, "utf8")).toBe(
            "third-party replacement\n",
        );
    });
});

test("reports post-link rollback failure without claiming publication success", () => {
    withTemporaryDirectory((directory) => {
        const output = join(directory, "certificate.json");
        const originalUnlink = fs.unlinkSync;
        const unlink = spyOn(fs, "unlinkSync").mockImplementation((path) => {
            if (String(path) === output) {
                throw new Error("simulated unlink failure");
            }
            return originalUnlink(path);
        });
        let snapshotChecks = 0;

        try {
            expect(() =>
                publishCertificates(output, [certificate], () => {
                    snapshotChecks += 1;
                    if (snapshotChecks === 2) {
                        throw new Error("snapshot changed");
                    }
                }),
            ).toThrow("Certificate publication rollback failed:");
        } finally {
            unlink.mockRestore();
        }

        expect(fs.existsSync(output)).toBe(true);
    });
});

test("rejects a corrupt certificate bundle before publication", () => {
    withTemporaryDirectory((directory) => {
        const output = join(directory, "certificate.json");
        const corruptCertificate = {
            ...certificate,
            certificateHash: "corrupt",
        };

        expect(() =>
            publishCertificates(output, [corruptCertificate], () => {}),
        ).toThrow("Certificate bundle changed before publication.");
        expect(fs.existsSync(output)).toBe(false);
    });
});

test("reports cleanup failure after publication without invalidating the committed artifact", () => {
    withTemporaryDirectory((directory) => {
        const output = join(directory, "certificate.json");
        const originalRemove = fs.rmSync;
        const cleanup = spyOn(fs, "rmSync").mockImplementation(
            (path, options) => {
                if (String(path).includes(".noulint-certificate-")) {
                    throw new Error("simulated cleanup failure");
                }
                return originalRemove(path, options);
            },
        );
        let publication: ReturnType<typeof publishCertificates> | undefined;

        try {
            publication = publishCertificates(output, [certificate], () => {});
        } finally {
            cleanup.mockRestore();
            for (const entry of fs.readdirSync(directory)) {
                if (entry.startsWith(".noulint-certificate-")) {
                    fs.rmSync(join(directory, entry), {
                        recursive: true,
                        force: true,
                    });
                }
            }
        }

        expect(publication).toBe("published-with-cleanup-failure");
        expect(fs.readFileSync(output, "utf8")).toContain(
            certificate.certificateHash,
        );
    });
});
