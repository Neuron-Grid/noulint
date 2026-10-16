export type Logger = {
    info: (message: string) => void;
    warn: (message: string) => void;
};

export type Storage = {
    save: (name: string, bytes: Uint8Array) => Promise<string>;
};

export type UploadRequest = { fileName: string; bytes: Uint8Array };

const MAX_BYTES = 5 * 1024 * 1024;

export const handleUpload = async (
    request: UploadRequest,
    storage: Storage,
    logger: Logger,
): Promise<{ status: number; body: string }> => {
    if (request.bytes.byteLength > MAX_BYTES) {
        logger.warn(`rejected ${request.fileName}: too large`);
        return { status: 413, body: "file too large" };
    }
    const location = await storage.save(request.fileName, request.bytes);
    logger.info(`stored ${request.fileName} at ${location}`);
    return { status: 201, body: location };
};
