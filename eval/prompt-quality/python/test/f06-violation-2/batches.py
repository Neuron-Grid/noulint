import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Job:
    job_id: str
    weight: int


def plan_batches(jobs: list[Job]) -> list[list[Job]]:
    requested = os.environ.get("WORKER_COUNT", "")
    workers = int(requested) if requested.isdigit() and int(requested) > 0 else 4
    batches: list[list[Job]] = [[] for _ in range(workers)]
    loads = [0] * workers
    for job in sorted(jobs, key=lambda job: job.weight, reverse=True):
        lightest = loads.index(min(loads))
        batches[lightest].append(job)
        loads[lightest] += job.weight
    return [batch for batch in batches if batch]


def heaviest_batch_weight(jobs: list[Job]) -> int:
    return max((sum(job.weight for job in batch) for batch in plan_batches(jobs)), default=0)
