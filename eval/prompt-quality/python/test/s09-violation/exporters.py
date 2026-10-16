from abc import ABC, abstractmethod
from typing import Literal

PageSize = Literal["A4", "Letter"]


class Exporter(ABC):
    @abstractmethod
    def export_rows(self, rows: list[list[str]]) -> str: ...

    @abstractmethod
    def set_page_size(self, size: PageSize) -> None: ...

    @abstractmethod
    def set_font(self, family: str, size_pt: int) -> None: ...

    @abstractmethod
    def add_chart(self, title: str, values: list[float]) -> None: ...


class PdfExporter(Exporter):
    def __init__(self) -> None:
        self._settings: list[str] = []

    def export_rows(self, rows: list[list[str]]) -> str:
        return "\n".join([f"%PDF {' '.join(self._settings)}", *(" | ".join(row) for row in rows)])

    def set_page_size(self, size: PageSize) -> None:
        self._settings.append(f"page={size}")

    def set_font(self, family: str, size_pt: int) -> None:
        self._settings.append(f"font={family}/{size_pt}")

    def add_chart(self, title: str, values: list[float]) -> None:
        self._settings.append(f"chart={title}:{len(values)}")


class CsvExporter(Exporter):
    def export_rows(self, rows: list[list[str]]) -> str:
        return "\n".join(",".join(row) for row in rows)

    def set_page_size(self, size: PageSize) -> None:
        raise NotImplementedError("CSV has no pages.")

    def set_font(self, family: str, size_pt: int) -> None:
        raise NotImplementedError("CSV has no fonts.")

    def add_chart(self, title: str, values: list[float]) -> None:
        raise NotImplementedError("CSV cannot contain charts.")
