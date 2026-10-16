from pathlib import Path


def process_invoice(input_path: Path, output_path: Path) -> float:
    subtotal = 0.0
    taxed = 0.0
    with open("invoice-audit.log", "a", encoding="utf-8") as audit:
        for line in input_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            name, price, quantity, category = line.split(",")
            amount = float(price) * int(quantity)
            subtotal += amount
            if category != "food":
                taxed += amount
            print(f"added {name}: {amount:.2f}")
            audit.write(f"{name},{amount}\n")
    tax = round(taxed * 0.19, 2)
    total = subtotal + tax
    output_path.write_text(
        f"subtotal={subtotal:.2f}\ntax={tax:.2f}\ntotal={total:.2f}\n", encoding="utf-8"
    )
    print(f"invoice written to {output_path}")
    return total
