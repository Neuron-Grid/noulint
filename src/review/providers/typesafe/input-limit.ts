export const isTokenLimitPayload = (status: number, body: unknown) => {
    if (
        status !== 400 ||
        typeof body !== "object" ||
        body === null ||
        !("detail" in body)
    )
        return false;
    const { detail } = body;
    return (
        typeof detail === "object" &&
        detail !== null &&
        "error_type" in detail &&
        detail.error_type === "max_tokens_exceeded"
    );
};
