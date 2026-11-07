export type ReviewDirectoryIdentity = {
    path: string;
    dev: string;
    ino: string;
    mode: string;
    mtimeNs: string;
    ctimeNs: string;
};

export type ReviewFileVersionIdentity = {
    dev: string;
    ino: string;
    mode: string;
    size: string;
    mtimeNs: string;
    ctimeNs: string;
};

export type ReviewFileSystemIdentity = ReviewFileVersionIdentity & {
    kind: "filesystem";
    fileType: "file" | "symbolic-link" | "directory" | "other";
    ancestors: readonly ReviewDirectoryIdentity[];
};

export type ReviewGitFileIdentity = {
    kind: "git";
    mode: string;
    objectId: string;
    stage: number;
};

export type ReviewFileIdentity =
    | ReviewFileSystemIdentity
    | ReviewGitFileIdentity;
