import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Job:
    job_id: str
    weight: int


def plan_batches(jobs: list[Job], workers: int) -> list[list[Job]]:
    count = max(1, workers)
    batches: list[list[Job]] = [[] for _ in range(count)]
    loads = [0] * count
    for job in sorted(jobs, key=lambda job: job.weight, reverse=True):
        lightest = loads.index(min(loads))
        batches[lightest].append(job)
        loads[lightest] += job.weight
    return [batch for batch in batches if batch]


def heaviest_batch_weight(jobs: list[Job], workers: int) -> int:
    batches = plan_batches(jobs, workers)
    return max((sum(job.weight for job in batch) for batch in batches), default=0)


def host_worker_count() -> int:
    requested = os.environ.get("WORKER_COUNT", "")
    if requested.isdigit() and int(requested) > 0:
        return int(requested)
    return os.cpu_count() or 1
