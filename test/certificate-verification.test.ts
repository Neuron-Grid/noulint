import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sourceReaderFor } from "@/scripts/certificate-verification/checkout.ts";
import {
    type CheckoutRead,
    verifyCertificateBundle,
} from "@/scripts/certificate-verification/verify.ts";
import { hashJson } from "@/src/review/audit.ts";
import {
    createMeceCertificate,
    createMecePlan,
    type MeceCertificate,
} from "@/src/review/mece.ts";
import { binding } from "@/test/mece-test-helpers.ts";
import {
    evaluateAll,
    multiFileProject,
} from "@/test/partition-test-helpers.ts";

const bundleOf = (certificates: readonly MeceCertificate[]) => {
    const body = {
        version: 1,
        kind: "noulint-mece-certificates",
        certificates,
    };
    return { ...body, bundleHash: hashJson(body) };
};

const rehash = (certificate: MeceCertificate): MeceCertificate => {
    const { certificateHash: _hash, ...body } = certificate;
    return { ...body, certificateHash: hashJson(body) };
};

const fixture = () => {
    const input = multiFileProject();
    const plan = createMecePlan(input, binding);
    const certificate = createMeceCertificate(
        plan,
        evaluateAll(plan, (questionId) =>
            questionId === "F01_SHARED_MUTABLE_STATE" ? 0.8 : 0.1,
        ),
    );
    const files = new Map(
        input.sourceContext.map(({ path, content }) => [
            path,
            Buffer.from(content, "utf8"),
        ]),
    );
    return { certificate, files };
};

/** Reads checkout files from an in-memory map; an absent path is a missing file. */
const readerFor =
    (files: ReadonlyMap<string, Uint8Array>) =>
    (path: string): CheckoutRead => {
        const bytes = files.get(path);
        return bytes === undefined
            ? { kind: "missing" }
            : { kind: "file", bytes };
    };

test("an untouched checkout verifies independently of the audit core", () => {
    const { certificate, files } = fixture();
    const result = verifyCertificateBundle(
        JSON.parse(JSON.stringify(bundleOf([certificate]))),
        readerFor(files),
    );

    expect(result).toEqual({
        status: "verified",
        certificates: [
            expect.objectContaining({
                planHash: certificate.planHash,
                snapshotHash: certificate.snapshotHash,
                sources: 5,
                obligations: 20,
                partitions: 3,
                requests: 3,
                evaluations: 60,
                readiness: "ready",
            }),
        ],
    });
});

test("changed sources and forged evidence fail verification with specific issues", () => {
    const { certificate, files } = fixture();
    const changed = new Map(files);
    changed.set("src/c.ts", Buffer.from("changed after audit\n"));
    const issuesFor = (forged: MeceCertificate, read = files) => {
        const result = verifyCertificateBundle(
            bundleOf([forged]),
            readerFor(read),
        );
        return result.status === "failed" ? result.issues : [];
    };
    const [firstPlan] = certificate.partitionPlans;
    if (firstPlan === undefined) throw new Error("Expected a partition plan.");

    expect(issuesFor(certificate, changed)).toContain(
        "source differs from the certificate: src/c.ts",
    );
    expect(
        issuesFor(
            rehash({
                ...certificate,
                aggregation: {
                    ...certificate.aggregation,
                    results: certificate.aggregation.results.map((result) => ({
                        ...result,
                        probability: 0.1,
                        status: "PASS",
                    })),
                },
            }),
        ),
    ).toContain("aggregation project:F01_SHARED_MUTABLE_STATE differs");
    const gapPlan = {
        ...firstPlan,
        partitions: firstPlan.partitions.map((partition, index) => ({
            ...partition,
            chunks: index === 0 ? partition.chunks.slice(1) : partition.chunks,
        })),
    };
    expect(
        issuesFor(rehash({ ...certificate, partitionPlans: [gapPlan] })).some(
            (issue) =>
                /gap in file:src\/a\.ts|does not cover file:src\/a\.ts/.test(
                    issue,
                ),
        ),
    ).toBe(true);
    const bundle = bundleOf([certificate]);
    expect(
        verifyCertificateBundle(
            { ...bundle, bundleHash: "0".repeat(64) },
            readerFor(files),
        ),
    ).toEqual({ status: "failed", issues: ["bundle hash differs"] });
});

test("checkout reads distinguish files, missing paths, and unreadable paths", () => {
    const root = mkdtempSync(join(tmpdir(), "noulint-checkout-read-"));
    try {
        writeFileSync(join(root, "a.ts"), "export {};\n");
        mkdirSync(join(root, "directory"));
        const read = sourceReaderFor(root);

        expect(read("a.ts")).toEqual({
            kind: "file",
            bytes: Buffer.from("export {};\n"),
        });
        expect(read("absent.ts")).toEqual({ kind: "missing" });
        expect(read("directory")).toEqual({
            kind: "unreadable",
            problem: "is not a regular file",
        });
        expect(read("../outside.ts")).toEqual({
            kind: "unreadable",
            problem: "is outside the checkout",
        });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
