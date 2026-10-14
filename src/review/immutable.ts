/** Freezes each own data-property value reachable from `value`, including cycles.
 * @param value The value to freeze in place without reading accessors.
 */
export const deepFreeze = <T>(value: T): T => {
    const visited = new WeakSet<object>();
    const freeze = (current: unknown) => {
        if (
            current === null ||
            typeof current !== "object" ||
            visited.has(current)
        )
            return;
        visited.add(current);
        for (const key of Reflect.ownKeys(current)) {
            const descriptor = Object.getOwnPropertyDescriptor(current, key);
            if (descriptor !== undefined && "value" in descriptor)
                freeze(descriptor.value);
        }
        Object.freeze(current);
    };
    freeze(value);
    return value;
};
