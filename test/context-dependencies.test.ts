import { expect, test } from "bun:test";
import { extractSourceDependencies } from "@/src/audit/dependencies.ts";
import { assertPartitionContent } from "@/src/audit/mece/partition-plan.ts";
import { createMecePlan } from "@/src/audit/mece.ts";
import {
    type PartitionSource,
    packSourcePartitions,
    type SourceSlice,
} from "@/src/audit/partition.ts";
import { createReviewRequest } from "@/src/review/client.ts";
import { binding } from "@/test/mece-test-helpers.ts";
import {
    partitionedRules,
    projectInput,
    sourceText,
} from "@/test/partition-test-helpers.ts";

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

test("JSONC trailing-comma removal preserves commas and delimiters inside alias strings", () => {
    expect(
        extractSourceDependencies([
            {
                path: "tsconfig.json",
                content: `\uFEFF{
                    "compilerOptions": {
                        "paths": { "#,}": ["./src/a,].ts",], },
                    },
                }`,
            },
            { path: "src/app.ts", content: 'import a from "#,}";' },
            { path: "src/a,].ts", content: "export default 1;" },
        ]),
    ).toEqual([{ from: "src/app.ts", to: "src/a,].ts" }]);
});

test.each([
    'import(/* webpackChunkName: "lazy" */ "./dep.ts")',
    'import(/*/ "not-the-path" */ "./dep.ts")',
    'require /* before call */ ( /* before path */ "./dep.ts" /* after path */ )',
    'import(// comment\r\n"./dep.ts"// closing comment\r)',
    'import(// comment\u2028"./dep.ts"// closing comment\u2029)',
])("module call comments preserve the dependency: %s", (content) => {
    expect(
        extractSourceDependencies([
            { path: "src/app.ts", content },
            { path: "src/dep.ts", content: "export {};" },
        ]),
    ).toEqual([{ from: "src/app.ts", to: "src/dep.ts" }]);
});

test.each([
    "import(variable)",
    'import(/* unterminated "./dep.ts")',
    'import(/*/ "./dep.ts")',
    `import(${"/* closed */ ".repeat(64)}"./dep.ts" + suffix)`,
])(
    "module call trivia does not consume an incomplete comment or expression",
    (content) => {
        expect(
            extractSourceDependencies([
                { path: "src/app.ts", content },
                { path: "src/dep.ts", content: "export {};" },
            ]),
        ).toEqual([]);
    },
);

test("JSONC line comments preserve aliases with CR and CRLF line endings", () => {
    for (const lineEnding of ["\r", "\r\n"]) {
        expect(
            extractSourceDependencies([
                {
                    path: "tsconfig.json",
                    content: TSCONFIG.replaceAll("\n", lineEnding),
                },
                { path: "src/app.ts", content: 'import "#lib";' },
                { path: "lib/index.ts", content: "export {};" },
            ]),
        ).toEqual([{ from: "src/app.ts", to: "lib/index.ts" }]);
    }
});

test("many import-like words in a string do not hide a later dependency", () => {
    expect(
        extractSourceDependencies([
            {
                path: "src/app.ts",
                content: `const note = "${"require /*".repeat(8_000)}"; import("./dep.ts");`,
            },
            { path: "src/dep.ts", content: "export {};" },
        ]),
    ).toEqual([{ from: "src/app.ts", to: "src/dep.ts" }]);
});

test("exact path aliases do not resolve longer specifiers with the same prefix", () => {
    expect(
        extractSourceDependencies([
            {
                path: "tsconfig.json",
                content: `{"compilerOptions":{"paths":{"#foo":["./src/exact.ts"]}}}`,
            },
            { path: "src/app.ts", content: 'import "#foobar";' },
            { path: "src/exact.ts", content: "export {};" },
        ]),
    ).toEqual([]);
});

test("an exact alias substitutes an empty wildcard in its target", () => {
    expect(
        extractSourceDependencies([
            {
                path: "tsconfig.json",
                content: `{"compilerOptions":{"paths":{"#exact":["./src/target*"]}}}`,
            },
            { path: "src/app.ts", content: 'import "#exact";' },
            { path: "src/target.ts", content: "export {};" },
        ]),
    ).toEqual([{ from: "src/app.ts", to: "src/target.ts" }]);
});

test("an exact alias wins over a wildcard regardless of config insertion order", () => {
    expect(
        extractSourceDependencies([
            {
                path: "tsconfig.json",
                content: `{"compilerOptions":{"paths":{"#foo*":["./src/wild.ts"],"#foo":["./src/exact.ts"]}}}`,
            },
            { path: "src/app.ts", content: 'import "#foo";' },
            { path: "src/wild.ts", content: "export {};" },
            { path: "src/exact.ts", content: "export {};" },
        ]),
    ).toEqual([{ from: "src/app.ts", to: "src/exact.ts" }]);
});

test("the longest matching wildcard does not fall through to a shorter mapping", () => {
    expect(
        extractSourceDependencies([
            {
                path: "tsconfig.json",
                content: `{"compilerOptions":{"paths":{"@/*":["./src/*"],"@/src/*":["./missing/*"]}}}`,
            },
            { path: "src/app.ts", content: 'import "@/src/target";' },
            { path: "src/target.ts", content: "export {};" },
        ]),
    ).toEqual([]);
});

test("wildcard alias matches are inserted literally instead of as replacement patterns", () => {
    expect(
        extractSourceDependencies([
            {
                path: "tsconfig.json",
                content: `{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}`,
            },
            { path: "src/app.ts", content: 'import "@/$&";' },
            { path: "src/$&.ts", content: "export {};" },
        ]),
    ).toEqual([{ from: "src/app.ts", to: "src/$&.ts" }]);
});

test("an unused empty alias pattern does not invalidate valid aliases", () => {
    expect(
        extractSourceDependencies([
            {
                path: "tsconfig.json",
                content: `{"compilerOptions":{"paths":{"": ["./unused"],"#x":["./target"]}}}`,
            },
            { path: "src/app.ts", content: 'import "#x";' },
            { path: "target.ts", content: "export {};" },
        ]),
    ).toEqual([{ from: "src/app.ts", to: "target.ts" }]);
});

test("a present config without compilerOptions has no aliases", () => {
    expect(
        extractSourceDependencies([
            { path: "tsconfig.json", content: `{"files":[]}` },
            { path: "src/app.ts", content: 'import "#missing";' },
            { path: "src/target.ts", content: "export {};" },
        ]),
    ).toEqual([]);
});

const malformedAliasConfigs = [
    ["invalid JSON", `{"compilerOptions":`],
    ["non-object root", `[]`],
    ["non-object compilerOptions", `{"compilerOptions":null}`],
    ["non-object paths", `{"compilerOptions":{"paths":[]}}`],
    [
        "non-string baseUrl",
        `{"compilerOptions":{"baseUrl":1,"paths":{"#x":["./x.ts"]}}}`,
    ],
    ["non-string alias target", `{"compilerOptions":{"paths":{"#x":[1]}}}`],
    ["empty alias targets", `{"compilerOptions":{"paths":{"#x":[]}}}`],
    [
        "multiple alias target wildcards",
        `{"compilerOptions":{"paths":{"#*": ["./*/*"]}}}`,
    ],
    [
        "duplicate key",
        `{"compilerOptions":{"paths":{"#x":["./a.ts"],"#x":["./b.ts"]}}}`,
    ],
    [
        "unterminated block comment",
        `{"compilerOptions":{"paths":{"#x":["./x.ts"]}}}/* unfinished`,
    ],
    [
        "block comment cannot fuse JSON tokens",
        `{"compilerOptions":{"baseUrl":1/* gap */2,"paths":{"#x":["./x.ts"]}}}`,
    ],
] as const;

for (const [label, config] of malformedAliasConfigs) {
    test(`malformed path alias config rejects ${label} without exposing contents`, () => {
        expect(() =>
            extractSourceDependencies([
                { path: "tsconfig.json", content: config },
                { path: "src/app.ts", content: 'import "#x";' },
            ]),
        ).toThrow("Invalid root tsconfig.json path aliases");
    });
}

test("malformed snapshot aliases fail before a provider request is sent", async () => {
    let requests = 0;
    const request = createReviewRequest({
        apiKey: "test-api-key",
        fetch: async () => {
            requests += 1;
            return Response.json({});
        },
    });
    const input = projectInput([
        {
            path: "tsconfig.json",
            content: `{"compilerOptions":{"paths":{"#broken":["private-config-marker",false]}}}`,
        },
        {
            path: "src/app.ts",
            content: 'import "#broken";\nexport const app = true;\n',
        },
    ]);

    const failure = await request(input, { partitioned: false }).then(
        () => undefined,
        (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error))
        throw new Error("Expected invalid path aliases to reject.");
    expect(failure.message).toContain(
        "Invalid root tsconfig.json path aliases",
    );
    expect(failure.message).not.toContain("private-config-marker");
    expect(requests).toBe(0);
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

test.each([12, 11])(
    "whole sources improve affinity only when the receiving partition fits (%d bytes)",
    (limit) => {
        const sources: PartitionSource[] = [
            { id: "a", path: "a", content: "aaaaaa" },
            { id: "b", path: "b", content: "bbbb" },
            { id: "c", path: "c", content: "cccc" },
            { id: "d", path: "d", content: "dddd" },
        ];
        const affinity = [
            ["a", "b"],
            ["c", "d"],
            ["b", "c"],
            ["b", "d"],
        ] as const;
        const fits = (slices: readonly SourceSlice[]) =>
            slices.reduce((bytes, slice) => bytes + slice.content.length, 0) <=
            limit;
        const result = packSourcePartitions(sources, fits, affinity);
        if (result.status !== "packed") throw new Error("Expected packing.");
        expect(
            result.partitions.map((p) =>
                p.map(({ sourceId }) => sourceId).toSorted(),
            ),
        ).toEqual(
            limit === 12
                ? [["a"], ["b", "c", "d"]]
                : [
                      ["a", "b"],
                      ["c", "d"],
                  ],
        );
        expect(result.partitions.every(fits)).toBe(true);
        expect(
            result.partitions
                .flat()
                .toSorted((a, b) => a.sourceId.localeCompare(b.sourceId))
                .map(({ sourceId, content }) => [sourceId, content]),
        ).toEqual(sources.map(({ id, content }) => [id, content]));
        expect(
            packSourcePartitions(sources.toReversed(), fits, [
                ...affinity.toReversed(),
                ["a", "b"],
                ["b", "a"],
            ]),
        ).toEqual(result);
    },
);

test("partition plans record which detected dependencies are split", () => {
    const files = ["a", "b", "c", "d", "e"].map((name) => ({
        path: `src/${name}.ts`,
        content: `${name === "a" ? 'import { e } from "./e.ts";\n' : ""}${name === "b" ? 'import { c } from "./c.ts";\nimport { d } from "./d.ts";\n' : ""}${sourceText(name, 32)}`,
    }));
    const input = projectInput(files);
    const plan = createMecePlan(input, binding, {
        rules: partitionedRules.slice(0, 1),
    });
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
