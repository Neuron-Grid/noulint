import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { parseStrictJson } from "../../src/review/providers/strict-json.ts";

/**
 * The prompt-quality dataset: a language registry (`dataset.json`) and one
 * sample manifest per language. Validation is pure over a file reader, reports
 * every issue it finds, and never accepts a partially valid dataset.
 */

export const SAMPLE_LABELS = ["violation", "clean"] as const;
export const DATASET_SPLITS = ["dev", "test"] as const;

export type SampleLabel = (typeof SAMPLE_LABELS)[number];
export type DatasetSplit = (typeof DATASET_SPLITS)[number];

export type DatasetLanguage = {
    id: string;
    extensions: readonly string[];
    /** Manifest path relative to the dataset root; sample files are relative to its directory. */
    manifest: string;
};

export type DatasetSample = {
    id: string;
    rule: string;
    label: SampleLabel;
    language: string;
    split: DatasetSplit;
    files: readonly string[];
    rationale: string;
    /** For a clean sample: the boundary pattern it exercises, such as `composition-root`. */
    boundary?: string;
};

export type SampleFile = { name: string; text: string };

export type LoadedSample = DatasetSample & {
    /** The files as sent for evaluation: basename and content only. */
    contents: readonly SampleFile[];
    contentHash: string;
};

export type Dataset = {
    languages: readonly DatasetLanguage[];
    samples: readonly LoadedSample[];
};

export type DatasetFileRead =
    | { kind: "file"; text: string }
    | { kind: "missing" }
    | { kind: "unreadable"; problem: string };

/** Reads a path relative to the dataset root. */
export type DatasetFileReader = (path: string) => DatasetFileRead;

export type DatasetCheck =
    | { ok: true; dataset: Dataset }
    | { ok: false; issues: readonly string[] };

export const MAX_SAMPLE_BYTES = 6000;
const MAX_RATIONALE_LENGTH = 320;
const IDENTIFIER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EXTENSION = /^\.[a-z0-9]+$/;

/**
 * Words that would tell the model the expected label or the rule under test.
 * Sample names and contents must describe their domain, not their purpose.
 */
const LEAK_WORDS =
    /violat|noulint|liskov|solid principle|single[- ]responsibility|open[-/ ]closed|dependency inversion|interface segregation/i;
/** Rule identifiers are uppercase, so `f64` or `s10n` stay legal. */
const LEAK_RULE_ID = /\b[FS](?:0[1-9]|10)\b|\b[FS](?:0[1-9]|10)_/;

const leaks = (text: string) =>
    LEAK_WORDS.test(text) || LEAK_RULE_ID.test(text);

type Issues = string[];

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const unknownKeys = (
    value: Record<string, unknown>,
    allowed: readonly string[],
) => Object.keys(value).filter((key) => !allowed.includes(key));

const isStringArray = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === "string");

const isOneOf = <T extends string>(
    values: readonly T[],
    value: unknown,
): value is T => values.some((item) => item === value);

/** A normalized relative POSIX path that stays inside its base directory. */
const isContainedPath = (path: string) =>
    path.length > 0 &&
    !path.includes("\\") &&
    !posix.isAbsolute(path) &&
    posix.normalize(path) === path &&
    path !== ".." &&
    !path.startsWith("../");

const sha256 = (value: string) =>
    createHash("sha256").update(value).digest("hex");

const parseJsonFile = (
    read: DatasetFileReader,
    path: string,
    issues: Issues,
): unknown => {
    const file = read(path);
    if (file.kind !== "file") {
        issues.push(
            `${path}: ${file.kind === "missing" ? "missing" : file.problem}`,
        );
        return undefined;
    }
    const parsed = parseStrictJson(file.text);
    if (!parsed.ok) {
        issues.push(`${path}: ${parsed.reason}`);
        return undefined;
    }
    return parsed.value;
};

const checkLanguage = (value: unknown, issues: Issues) => {
    if (
        !isRecord(value) ||
        unknownKeys(value, ["id", "extensions", "manifest"]).length > 0 ||
        typeof value["id"] !== "string" ||
        !IDENTIFIER.test(value["id"]) ||
        !isStringArray(value["extensions"]) ||
        value["extensions"].length === 0 ||
        !value["extensions"].every((extension) => EXTENSION.test(extension)) ||
        typeof value["manifest"] !== "string" ||
        !isContainedPath(value["manifest"])
    ) {
        issues.push(
            `dataset.json: invalid language entry ${JSON.stringify(value)}`,
        );
        return undefined;
    }
    return {
        id: value["id"],
        extensions: [...value["extensions"]],
        manifest: value["manifest"],
    } satisfies DatasetLanguage;
};

const checkRegistry = (value: unknown, issues: Issues) => {
    if (
        !isRecord(value) ||
        unknownKeys(value, ["version", "languages"]).length > 0 ||
        value["version"] !== 1 ||
        !Array.isArray(value["languages"]) ||
        value["languages"].length === 0
    ) {
        issues.push(
            "dataset.json: expected { version: 1, languages: [...] } with at least one language",
        );
        return [];
    }
    const languages = value["languages"].flatMap((entry) => {
        const language = checkLanguage(entry, issues);
        return language === undefined ? [] : [language];
    });
    const ids = languages.map(({ id }) => id);
    if (new Set(ids).size !== ids.length)
        issues.push("dataset.json: duplicate language id");
    return languages;
};

const SAMPLE_KEYS = [
    "id",
    "rule",
    "label",
    "language",
    "split",
    "files",
    "rationale",
    "boundary",
] as const;

const isIdentifier = (value: unknown): value is string =>
    typeof value === "string" && IDENTIFIER.test(value);

const areSampleFiles = (value: unknown) =>
    isStringArray(value) &&
    value.length > 0 &&
    value.every(isContainedPath) &&
    new Set(value.map((file) => posix.basename(file))).size === value.length;

const isRationale = (value: unknown) =>
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_RATIONALE_LENGTH &&
    !value.includes("\n");

/** Each field check and the issue reported when it fails. */
const SAMPLE_FIELD_CHECKS: readonly (readonly [
    (
        value: Record<string, unknown>,
        language: DatasetLanguage,
        ruleIds: readonly string[],
    ) => boolean,
    string,
])[] = [
    [(value) => isIdentifier(value["id"]), "id must be lowercase kebab-case"],
    [
        (value, _language, ruleIds) =>
            typeof value["rule"] === "string" &&
            ruleIds.includes(value["rule"]),
        "rule must be one of the audited rule IDs",
    ],
    [
        (value) => isOneOf(SAMPLE_LABELS, value["label"]),
        "label must be violation or clean",
    ],
    [
        (value, language) => value["language"] === language.id,
        "language must match the manifest language",
    ],
    [
        (value) => isOneOf(DATASET_SPLITS, value["split"]),
        "split must be dev or test",
    ],
    [
        (value) => areSampleFiles(value["files"]),
        "files must be unique contained paths with unique basenames",
    ],
    [
        (value) => isRationale(value["rationale"]),
        `rationale must be one line of at most ${MAX_RATIONALE_LENGTH} characters`,
    ],
    [
        (value) =>
            value["boundary"] === undefined ||
            (isIdentifier(value["boundary"]) && value["label"] === "clean"),
        "boundary must be a kebab-case tag on a clean sample",
    ],
];

/** Field-level problems of one manifest entry, before any file is read. */
const sampleFieldIssues = (
    value: Record<string, unknown>,
    language: DatasetLanguage,
    ruleIds: readonly string[],
) => [
    ...unknownKeys(value, SAMPLE_KEYS).map((key) => `unknown key ${key}`),
    ...SAMPLE_FIELD_CHECKS.flatMap(([check, issue]) =>
        check(value, language, ruleIds) ? [] : [issue],
    ),
];

/** Problems of one sample file: existence, language, size, and label leakage. */
const fileIssues = (
    path: string,
    file: DatasetFileRead,
    language: DatasetLanguage,
) => {
    if (file.kind !== "file")
        return [
            `${path}: ${file.kind === "missing" ? "missing" : file.problem}`,
        ];
    const name = posix.basename(path);
    return [
        ...(language.extensions.includes(posix.extname(name))
            ? []
            : [`${path}: extension is not registered for ${language.id}`]),
        ...(file.text.trim().length > 0 ? [] : [`${path}: empty`]),
        ...(leaks(name) || leaks(file.text)
            ? [`${path}: name or content reveals the rule or label`]
            : []),
    ];
};

const checkSample = (
    value: unknown,
    context: Readonly<{
        language: DatasetLanguage;
        ruleIds: readonly string[];
        read: DatasetFileReader;
        issues: Issues;
    }>,
): LoadedSample | undefined => {
    const { language, ruleIds, read, issues } = context;
    if (!isRecord(value)) {
        issues.push(`${language.manifest}: sample entry is not an object`);
        return undefined;
    }
    const label = `${language.manifest}: sample ${String(value["id"])}`;
    const fieldIssues = sampleFieldIssues(value, language, ruleIds);
    if (fieldIssues.length > 0) {
        issues.push(...fieldIssues.map((issue) => `${label}: ${issue}`));
        return undefined;
    }
    const sample = value as DatasetSample;
    const base = posix.dirname(language.manifest);
    const paths = sample.files.map((file) => posix.join(base, file));
    const reads = paths.map((path) => ({ path, file: read(path) }));
    const contentIssues = reads.flatMap(({ path, file }) =>
        fileIssues(path, file, language),
    );
    const contents = reads.flatMap(({ path, file }) =>
        file.kind === "file"
            ? [{ name: posix.basename(path), text: file.text }]
            : [],
    );
    const bytes = contents.reduce(
        (total, { text }) => total + Buffer.byteLength(text, "utf8"),
        0,
    );
    if (bytes > MAX_SAMPLE_BYTES)
        contentIssues.push(`exceeds ${MAX_SAMPLE_BYTES} bytes`);
    if (contentIssues.length > 0) {
        issues.push(...contentIssues.map((issue) => `${label}: ${issue}`));
        return undefined;
    }
    return {
        ...sample,
        files: [...sample.files],
        contents,
        contentHash: sha256(
            JSON.stringify(contents.map(({ name, text }) => [name, text])),
        ),
    };
};

const checkManifest = (
    language: DatasetLanguage,
    ruleIds: readonly string[],
    read: DatasetFileReader,
    issues: Issues,
) => {
    const manifest = parseJsonFile(read, language.manifest, issues);
    if (manifest === undefined) return [];
    if (
        !isRecord(manifest) ||
        unknownKeys(manifest, ["version", "language", "samples"]).length > 0 ||
        manifest["version"] !== 1 ||
        manifest["language"] !== language.id ||
        !Array.isArray(manifest["samples"])
    ) {
        issues.push(
            `${language.manifest}: expected { version: 1, language: "${language.id}", samples: [...] }`,
        );
        return [];
    }
    return manifest["samples"].flatMap((entry) => {
        const sample = checkSample(entry, { language, ruleIds, read, issues });
        return sample === undefined ? [] : [sample];
    });
};

/** Every language × split × rule × label cell needs at least one sample. */
const coverageIssues = (
    languages: readonly DatasetLanguage[],
    samples: readonly LoadedSample[],
    ruleIds: readonly string[],
) => {
    const present = new Set(
        samples.map(
            ({ language, split, rule, label }) =>
                `${language}/${split}/${rule}/${label}`,
        ),
    );
    return languages.flatMap(({ id }) =>
        DATASET_SPLITS.flatMap((split) =>
            ruleIds.flatMap((rule) =>
                SAMPLE_LABELS.flatMap((label) => {
                    const cell = `${id}/${split}/${rule}/${label}`;
                    return present.has(cell) ? [] : [`no sample for ${cell}`];
                }),
            ),
        ),
    );
};

const duplicateIssues = (samples: readonly LoadedSample[]) => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { id } of samples) {
        if (seen.has(id)) duplicates.add(id);
        seen.add(id);
    }
    return [...duplicates].map((id) => `duplicate sample id ${id}`);
};

/**
 * Validates the registry, every manifest entry, every referenced file, ID
 * uniqueness, and complete rule × label coverage per language and split.
 * @param read Reads a dataset-relative path.
 * @param ruleIds The rule universe the dataset must cover exactly.
 */
export const checkDataset = (
    read: DatasetFileReader,
    ruleIds: readonly string[],
): DatasetCheck => {
    const issues: Issues = [];
    const languages = checkRegistry(
        parseJsonFile(read, "dataset.json", issues),
        issues,
    );
    const samples = languages.flatMap((language) =>
        checkManifest(language, ruleIds, read, issues),
    );
    issues.push(
        ...duplicateIssues(samples),
        ...coverageIssues(languages, samples, ruleIds),
    );
    return issues.length === 0
        ? { ok: true, dataset: { languages, samples } }
        : { ok: false, issues };
};

const isNotFound = (error: unknown) =>
    error instanceof Error && "code" in error && error.code === "ENOENT";

/** The absolute path of a dataset-relative path, or undefined when it leaves the root. */
const containedTarget = (root: string, path: string) => {
    const target = resolve(root, path);
    const fromRoot = relative(root, target);
    return isContainedPath(path) &&
        !isAbsolute(fromRoot) &&
        !fromRoot.startsWith(`..${sep}`)
        ? target
        : undefined;
};

/** Reads dataset files as strict UTF-8 without following symlinks or leaving the root. */
export const nodeDatasetReader =
    (root: string): DatasetFileReader =>
    (path) => {
        const target = containedTarget(root, path);
        if (target === undefined)
            return { kind: "unreadable", problem: "is outside the dataset" };
        try {
            if (!lstatSync(target).isFile())
                return { kind: "unreadable", problem: "is not a regular file" };
            return {
                kind: "file",
                text: new TextDecoder("utf-8", { fatal: true }).decode(
                    readFileSync(target),
                ),
            };
        } catch (error) {
            return isNotFound(error)
                ? { kind: "missing" }
                : { kind: "unreadable", problem: "could not be read as UTF-8" };
        }
    };

/** The samples of one split, in manifest order. */
export const samplesInSplit = (dataset: Dataset, split: DatasetSplit) =>
    dataset.samples.filter((sample) => sample.split === split);
