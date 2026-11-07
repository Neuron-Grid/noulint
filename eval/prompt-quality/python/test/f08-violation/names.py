def unique_names(names: list[str]) -> list[str]:
    work = names
    changed = True
    while changed:
        changed = False
        index = 0
        while index < len(work):
            trimmed = work[index].strip().lower()
            if work[index] != trimmed:
                work[index] = trimmed
                changed = True
            if work.index(trimmed) != index:
                del work[index]
                changed = True
                continue
            index += 1
    work.sort()
    return work
