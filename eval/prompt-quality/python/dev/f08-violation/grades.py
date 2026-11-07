def honor_roll(students: list[dict]) -> list[str]:
    for student in students:
        total = 0
        for score in student["scores"]:
            total += score
        student["average"] = total / max(1, len(student["scores"]))
    for student in students:
        student["letter"] = "A" if student["average"] >= 90 else "B"
    result = []
    index = 0
    found = False
    while index < len(students):
        found = students[index]["letter"] == "A"
        if found:
            result.append(students[index]["name"])
        index += 1
    result.sort()
    return result
