import { expect, test } from "bun:test";

import { extractSourceDependencies } from "@/src/review/dependencies.ts";
import { assertPartitionContent } from "@/src/review/mece/partition-plan.ts";
import { createMecePlan } from "@/src/review/mece.ts";
import {
    type PartitionSource,
    packSourcePartitions,
    type SourceSlice,
} from "@/src/review/partition.ts";
import { binding } from "@/test/mece-test-helpers.ts";
import { projectInput, sourceText } from "@/test/partition-test-helpers.ts";

const TSCONFIG = `{
    // Comments and trailing commas are valid in tsconfig.json.
    "compilerOptions": {
        "baseUrl": ".",
        "paths": { "@/*": ["./*"], "#lib": ["lib/index.ts"], },
    },
}
`;

test("static imports resolve relative paths, tsconfig aliases, and TypeScript extensions", () => {
    const files = [
        { path: "tsconfig.json", content: TSCONFIG },
        {
            path: "src/app.ts",
            content: [
                'import { a } from "./a.js";',
                'import type { B } from "@/src/b.ts";',
                'export { c } from "./c";',
                'import "./side-effect";',
                'const lazy = await import("#lib");',
                'const legacy = require("../src/d");',
                'import { readFileSync } from "node:fs";',
                'import zod from "zod";',
                'import self from "./app.ts";',
            ].join("\n"),
        },
        { path: "src/a.ts", content: "export const a = 1;\n" },
        { path: "src/b.ts", content: "export type B = 1;\n" },
        { path: "src/c/index.ts", content: "export const c = 1;\n" },
        { path: "src/side-effect.ts", content: "\n" },
        { path: "src/d.ts", content: "export const d = 1;\n" },
        { path: "lib/index.ts", content: "export const lib = 1;\n" },
        { path: "README.md", content: 'import x from "./src/a.ts"\n' },
    ];

    expect(extractSourceDependencies(files)).toEqual([
        { from: "src/app.ts", to: "lib/index.ts" },
        { from: "src/app.ts", to: "src/a.ts" },
        { from: "src/app.ts", to: "src/b.ts" },
        { from: "src/app.ts", to: "src/c/index.ts" },
        { from: "src/app.ts", to: "src/d.ts" },
        { from: "src/app.ts", to: "src/side-effect.ts" },
    ]);
    expect(
        extractSourceDependencies(
            files.filter(({ path }) => path !== "tsconfig.json"),
        ),
    ).not.toContainEqual({ from: "src/app.ts", to: "src/b.ts" });
});

test("related sources are grouped into one partition when they fit together", () => {
    const sources: PartitionSource[] = ["a", "b", "c", "d"].map((name) => ({
        id: `file:src/${name}.ts`,
        path: `src/${name}.ts`,
        content: `${name.repeat(40)}\n`,
    }));
    const fits = (slices: readonly SourceSlice[]) =>
        slices.reduce((total, slice) => total + slice.content.length, 0) <= 100;
    const paths = (partitions: readonly (readonly SourceSlice[])[]) =>
        partitions.map((slices) => slices.map(({ path }) => path).toSorted());
    const grouped = packSourcePartitions(sources, fits, [
        ["file:src/a.ts", "file:src/d.ts"],
        ["file:src/b.ts", "file:src/c.ts"],
    ]);
    const ungrouped = packSourcePartitions(sources, fits);
    if (grouped.status !== "packed" || ungrouped.status !== "packed")
        throw new Error("Expected packed partitions.");

    expect(paths(ungrouped.partitions)).toEqual([
        ["src/a.ts", "src/b.ts"],
        ["src/c.ts", "src/d.ts"],
    ]);
    expect(paths(grouped.partitions)).toEqual([
        ["src/a.ts", "src/d.ts"],
        ["src/b.ts", "src/c.ts"],
    ]);
    expect(
        packSourcePartitions(sources.toReversed(), fits, [
            ["file:src/c.ts", "file:src/b.ts"],
            ["file:src/d.ts", "file:src/a.ts"],
        ]),
    ).toEqual(grouped);
});

test("partition plans record which detected dependencies are split", () => {
    const files = ["a", "b", "c", "d", "e"].map((name) => ({
        path: `src/${name}.ts`,
        content: `${name === "a" ? 'import { e } from "./e.ts";\n' : ""}${name === "b" ? 'import { c } from "./c.ts";\nimport { d } from "./d.ts";\n' : ""}${sourceText(name, 32)}`,
    }));
    const input = projectInput(files);
    const plan = createMecePlan(input, binding);
    const partitionPlan = plan.partitionPlans[0];
    if (partitionPlan === undefined) throw new Error("Expected a plan.");
    const holding = (path: string) =>
        partitionPlan.partitions.findIndex(({ chunks }) =>
            chunks.some((chunk) => chunk.path === path),
        );

    expect(partitionPlan.method).toBe("source-unit-packing");
    expect(
        partitionPlan.dependencies.edges.map(({ from, to }) => `${from}>${to}`),
    ).toEqual(["src/a.ts>src/e.ts", "src/b.ts>src/c.ts", "src/b.ts>src/d.ts"]);
    expect(holding("src/a.ts")).toBe(holding("src/e.ts"));
    expect(
        partitionPlan.dependencies.edges.find(({ from }) => from === "src/a.ts")
            ?.colocated,
    ).toBe(true);
    expect(partitionPlan.dependencies.splitCount).toBe(
        partitionPlan.dependencies.edges.filter(({ colocated }) => !colocated)
            .length,
    );

    const forged = structuredClone(plan.partitionPlans).map((recorded) => ({
        ...recorded,
        dependencies: {
            ...recorded.dependencies,
            edges: recorded.dependencies.edges.slice(1),
        },
    }));
    expect(() => assertPartitionContent(forged, input, binding)).toThrow(
        /does not record the snapshot's dependencies/,
    );
});
