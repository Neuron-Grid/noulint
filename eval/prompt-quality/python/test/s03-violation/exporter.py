from dataclasses import dataclass
from typing import Literal

Format = Literal["pdf", "docx", "html", "markdown"]


@dataclass(frozen=True)
class Doc:
    title: str
    paragraphs: tuple[str, ...]


def export_document(doc: Doc, fmt: Format) -> str:
    if fmt == "pdf":
        return "%PDF-1.7\n" + doc.title + "\n" + "\n".join(doc.paragraphs)
    if fmt == "docx":
        return f"<w:document><w:t>{doc.title}</w:t></w:document>"
    if fmt == "html":
        return f"<h1>{doc.title}</h1>" + "".join(f"<p>{text}</p>" for text in doc.paragraphs)
    return f"# {doc.title}\n\n" + "\n\n".join(doc.paragraphs)


def file_extension(fmt: Format) -> str:
    if fmt == "pdf":
        return ".pdf"
    if fmt == "docx":
        return ".docx"
    if fmt == "html":
        return ".html"
    return ".md"


def mime_type(fmt: Format) -> str:
    if fmt == "pdf":
        return "application/pdf"
    if fmt == "docx":
        return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    if fmt == "html":
        return "text/html"
    return "text/markdown"
