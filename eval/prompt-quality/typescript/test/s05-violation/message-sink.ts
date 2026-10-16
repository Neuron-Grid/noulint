export interface MessageSink {
    /** Delivers `text` to the recipient. Any non-empty text is accepted. */
    send(recipient: string, text: string): void;
}

export class EmailSink implements MessageSink {
    readonly sent: string[] = [];

    send(recipient: string, text: string): void {
        this.sent.push(`${recipient}: ${text}`);
    }
}

export class SmsSink implements MessageSink {
    readonly sent: string[] = [];

    send(recipient: string, text: string): void {
        if (text.length > 160)
            throw new Error("SMS text must be at most 160 characters.");
        if (/[^\x20-\x7e]/.test(text))
            throw new Error("SMS text must be plain ASCII.");
        this.sent.push(`${recipient}: ${text}`);
    }
}

export const notifyAll = (
    sink: MessageSink,
    recipients: readonly string[],
    text: string,
) => {
    for (const recipient of recipients) sink.send(recipient, text);
};
