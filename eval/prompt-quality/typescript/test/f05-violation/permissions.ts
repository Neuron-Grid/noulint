import { AsyncLocalStorage } from "node:async_hooks";

export type User = { id: string; roles: readonly string[] };
export type Document = { id: string; ownerId: string; locked: boolean };

export const requestContext = new AsyncLocalStorage<{ user: User }>();

export const canEdit = (document: Document): boolean => {
    const user = requestContext.getStore()?.user;
    if (user === undefined || document.locked) return false;
    return user.id === document.ownerId || user.roles.includes("editor");
};

export const editableIds = (documents: readonly Document[]): string[] =>
    documents.filter(canEdit).map((document) => document.id);

export const withUser = <T>(user: User, run: () => T): T =>
    requestContext.run({ user }, run);
