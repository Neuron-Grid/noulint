export type Hit = { id: string; score: number };

export interface RankedResults {
    /** Returns at most `n` hits, sorted by descending score. */
    top(n: number): Hit[];
}

export class ScoredResults implements RankedResults {
    constructor(private readonly hits: readonly Hit[]) {}

    top(n: number): Hit[] {
        return this.hits
            .toSorted((left, right) => right.score - left.score)
            .slice(0, n);
    }
}

export class StreamingResults implements RankedResults {
    private readonly received: Hit[] = [];

    accept(hit: Hit): void {
        this.received.push(hit);
    }

    top(n: number): Hit[] {
        return this.received.slice(0, n);
    }
}

export const bestHit = (results: RankedResults): Hit | undefined =>
    results.top(1)[0];
