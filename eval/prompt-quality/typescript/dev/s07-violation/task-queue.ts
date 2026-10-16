export type Task = { id: string; payload: string };

export interface TaskQueue {
    /** Returns the next task without removing it from the queue. */
    peek(): Task | undefined;
    /** Removes and returns the next task. */
    take(): Task | undefined;
    size(): number;
}

export class ArrayTaskQueue implements TaskQueue {
    constructor(private readonly tasks: Task[] = []) {}

    peek(): Task | undefined {
        return this.tasks[0];
    }

    take(): Task | undefined {
        return this.tasks.shift();
    }

    size(): number {
        return this.tasks.length;
    }
}

export class LeasedTaskQueue implements TaskQueue {
    constructor(private readonly pending: Task[] = []) {}

    peek(): Task | undefined {
        return this.pending.shift();
    }

    take(): Task | undefined {
        return this.pending.shift();
    }

    size(): number {
        return this.pending.length;
    }
}

export const nextTaskId = (queue: TaskQueue): string | undefined =>
    queue.peek()?.id;
