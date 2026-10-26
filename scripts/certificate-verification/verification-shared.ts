import { createHash } from "node:crypto";

import type {
    ContextPartitionPlan,
    MeceCertificate,
} from "@/src/audit/mece.ts";

export type ContextRecord = MeceCertificate["contextPlans"][number];
export type Partition = ContextPartitionPlan["partitions"][number];
export type Rule = MeceCertificate["ruleManifest"]["rules"][number];
export type Evaluation = MeceCertificate["evaluations"][number];
export type RequestRecord = MeceCertificate["requests"][number];
export type CertificateBinding = Extract<
    MeceCertificate,
    { version: 3 }
>["binding"];
export type Chunk = Partition["chunks"][number];
export type Coverage = ContextPartitionPlan["coverage"][number];

export const EXPECTED_SOFT_PARTITION_TARGET_REQUEST_BYTES = 24_000;

export const compare = (left: string, right: string) =>
    left < right ? -1 : left > right ? 1 : 0;

export const canonical = (value: unknown): string => {
    if (value === null || typeof value !== "object")
        return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    return `{${Object.entries(value)
        .sort(([left], [right]) => compare(left, right))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
        .join(",")}}`;
};

export const sha256 = (value: string | Uint8Array) =>
    createHash("sha256").update(value).digest("hex");

export const digest = (value: unknown) => sha256(canonical(value));

export const classify = (probability: number) =>
    probability >= 0.9
        ? "BLOCK"
        : probability >= 0.7
          ? "WARN"
          : probability <= 0.3
            ? "PASS"
            : "UNCERTAIN";

export const sameSet = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length &&
    new Set(left).size === left.length &&
    left.every((value) => right.includes(value));

export const pairKey = (obligationId: string, partitionId: string) =>
    `${obligationId}\u0000${partitionId}`;

export const lineOf = (bytes: Uint8Array, offset: number) =>
    Buffer.from(bytes.subarray(0, offset))
        .toString("utf8")
        .split(/\r\n|\r|\n/u).length;

export const assignedTo = (plan: ContextPartitionPlan, obligationId: string) =>
    plan.assignments.find((item) => item.obligationId === obligationId)
        ?.partitionIds ?? plan.partitions.map(({ id }) => id);

export const nonblankString = (value: unknown): value is string =>
    typeof value === "string" && value.trim().length > 0;
