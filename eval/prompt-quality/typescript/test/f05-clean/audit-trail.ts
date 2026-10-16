export type AuditEvent = { at: string; actor: string; action: string };

export type Clock = { now: () => Date };
export type EventSink = { append: (event: AuditEvent) => void };

export class AuditTrail {
    constructor(
        private readonly clock: Clock,
        private readonly sink: EventSink,
    ) {}

    record(actor: string, action: string): AuditEvent {
        const event = { at: this.clock.now().toISOString(), actor, action };
        this.sink.append(event);
        return event;
    }
}

export const recordLogin = (trail: AuditTrail, userId: string): AuditEvent =>
    trail.record(userId, "login");
