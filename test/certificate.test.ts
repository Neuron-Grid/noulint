import { expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CertificateFilesystem } from "@/src/adapters/certificate/filesystem.ts";
import { nodeCertificateFilesystem } from "@/src/adapters/certificate/node-filesystem.ts";
import {
    publishCertificates,
    resolveCertificatePath,
} from "@/src/adapters/certificate.ts";
import { SYSTEM_ONE_PROVIDER_MODEL_BINDINGS } from "@/src/adapters/providers/system-one/catalog.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import {
    createMeceCertificate,
    createMeceEvaluation,
    createMecePlan,
    meceEvaluationContext,
} from "@/src/audit/mece.ts";
import type { SystemOneResult } from "@/src/audit/system-one/model.ts";
import { reportedModelFor } from "@/test/system-one-model-helpers.ts";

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
            reportedModel: reportedModelFor(plan.binding.responseModel),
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

test("default certificate filesystem operations cannot be replaced", () => {
    const originalRealpath = nodeCertificateFilesystem.realpath;

    expect(
        Reflect.set(nodeCertificateFilesystem, "realpath", () => "/tmp"),
    ).toBe(false);
    expect(nodeCertificateFilesystem.realpath).toBe(originalRealpath);
});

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

test.each([
    ["default filesystem", undefined],
    [
        "publication capabilities only",
        {
            makeTemporaryDirectory:
                nodeCertificateFilesystem.makeTemporaryDirectory,
            writeNewSyncedFile: nodeCertificateFilesystem.writeNewSyncedFile,
            identity: nodeCertificateFilesystem.identity,
            link: nodeCertificateFilesystem.link,
            unlink: nodeCertificateFilesystem.unlink,
            removeDirectory: nodeCertificateFilesystem.removeDirectory,
        },
    ],
] as const)(
    "publishes a new validated certificate bundle with %s",
    (_label, filesystem) => {
        withTemporaryDirectory((directory) => {
            const output = join(directory, "certificate.json");

            let snapshotChecks = 0;
            expect(
                publishCertificates(
                    output,
                    [certificate],
                    () => {
                        snapshotChecks += 1;
                    },
                    filesystem,
                ),
            ).toBe("published");
            expect(snapshotChecks).toBe(2);
            const contents = fs.readFileSync(output, "utf8");
            expect(contents).toContain('"kind": "noulint-mece-certificates"');
            expect(contents).toContain(
                `"certificateHash": "${certificate.certificateHash}"`,
            );
            expect(contents).toContain('"bundleHash":');
        });
    },
);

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

test("resolves relative certificate paths against the filesystem cwd capability", () => {
    withTemporaryDirectory((directory) => {
        const repository = join(directory, "repository");
        fs.mkdirSync(repository);
        const realDirectory = fs.realpathSync(directory);
        const filesystem = {
            realpath: nodeCertificateFilesystem.realpath,
            cwd: () => realDirectory,
        };

        expect(
            resolveCertificatePath(repository, "certificate.json", filesystem),
        ).toBe(join(realDirectory, "certificate.json"));
    });
});

test("resolves absolute certificate paths without reading the filesystem cwd", () => {
    withTemporaryDirectory((directory) => {
        const repository = join(directory, "repository");
        fs.mkdirSync(repository);
        const realDirectory = fs.realpathSync(directory);
        const filesystem = {
            realpath: nodeCertificateFilesystem.realpath,
            cwd: () => {
                throw new Error("cwd is unavailable");
            },
        };

        expect(
            resolveCertificatePath(
                repository,
                join(realDirectory, "certificate.json"),
                filesystem,
            ),
        ).toBe(join(realDirectory, "certificate.json"));
    });
});

test("accepts legacy certificate filesystems without a cwd method", () => {
    withTemporaryDirectory((directory) => {
        const repository = join(directory, "repository");
        fs.mkdirSync(repository);
        const realDirectory = fs.realpathSync(directory);
        const filesystem: Omit<CertificateFilesystem, "cwd"> = {
            realpath: nodeCertificateFilesystem.realpath,
            makeTemporaryDirectory:
                nodeCertificateFilesystem.makeTemporaryDirectory,
            writeNewSyncedFile: nodeCertificateFilesystem.writeNewSyncedFile,
            identity: nodeCertificateFilesystem.identity,
            link: nodeCertificateFilesystem.link,
            unlink: nodeCertificateFilesystem.unlink,
            removeDirectory: nodeCertificateFilesystem.removeDirectory,
        };

        expect(
            resolveCertificatePath(
                repository,
                join(realDirectory, "certificate.json"),
                filesystem,
            ),
        ).toBe(join(realDirectory, "certificate.json"));
    });
});

test("rejects relative filesystem paths instead of falling back to the process cwd", () => {
    const invalidFilesystems: CertificateFilesystem[] = [
        {
            ...nodeCertificateFilesystem,
            cwd: () => "relative-cwd",
            realpath: (path) => path,
        },
        {
            ...nodeCertificateFilesystem,
            cwd: () => "/output",
            realpath: (path) =>
                path === "/repository" ? "relative-root" : path,
        },
        {
            ...nodeCertificateFilesystem,
            cwd: () => "/output",
            realpath: (path) => (path === "/output" ? "relative-parent" : path),
        },
    ];

    for (const filesystem of invalidFilesystems) {
        expect(() =>
            resolveCertificatePath(
                "/repository",
                "certificate.json",
                filesystem,
            ),
        ).toThrow("Certificate filesystem must return absolute paths.");
    }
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
        const filesystem: CertificateFilesystem = {
            ...nodeCertificateFilesystem,
            link: (sourcePath, outputPath) => {
                nodeCertificateFilesystem.link(sourcePath, outputPath);
                fs.writeFileSync(source, "after\n");
            },
        };
        let snapshotChecks = 0;
        let artifactVisibleAtPostLinkCheck = false;

        expect(() =>
            publishCertificates(
                output,
                [certificate],
                () => {
                    snapshotChecks += 1;
                    if (snapshotChecks === 2) {
                        artifactVisibleAtPostLinkCheck = fs.existsSync(output);
                    }
                    if (fs.readFileSync(source, "utf8") !== "before\n") {
                        throw new Error("snapshot changed");
                    }
                },
                filesystem,
            ),
        ).toThrow("snapshot changed");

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
        const filesystem: CertificateFilesystem = {
            ...nodeCertificateFilesystem,
            unlink: (path) => {
                if (path === output) {
                    throw new Error("simulated unlink failure");
                }
                nodeCertificateFilesystem.unlink(path);
            },
        };
        let snapshotChecks = 0;

        expect(() =>
            publishCertificates(
                output,
                [certificate],
                () => {
                    snapshotChecks += 1;
                    if (snapshotChecks === 2) {
                        throw new Error("snapshot changed");
                    }
                },
                filesystem,
            ),
        ).toThrow("Certificate publication rollback failed:");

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
        const filesystem: CertificateFilesystem = {
            ...nodeCertificateFilesystem,
            removeDirectory: () => {
                throw new Error("simulated cleanup failure");
            },
        };

        const publication = publishCertificates(
            output,
            [certificate],
            () => {},
            filesystem,
        );
        for (const entry of fs.readdirSync(directory)) {
            if (entry.startsWith(".noulint-certificate-")) {
                fs.rmSync(join(directory, entry), {
                    recursive: true,
                    force: true,
                });
            }
        }

        expect(publication).toBe("published-with-cleanup-failure");
        expect(fs.readFileSync(output, "utf8")).toContain(
            certificate.certificateHash,
        );
    });
});
