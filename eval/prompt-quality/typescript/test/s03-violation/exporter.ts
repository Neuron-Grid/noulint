export type Format = "pdf" | "docx" | "html" | "markdown";
export type Doc = { title: string; paragraphs: readonly string[] };

export const exportDocument = (doc: Doc, format: Format): string => {
    if (format === "pdf")
        return `%PDF-1.7\n${doc.title}\n${doc.paragraphs.join("\n")}`;
    if (format === "docx")
        return `<w:document><w:t>${doc.title}</w:t></w:document>`;
    if (format === "html") {
        return `<h1>${doc.title}</h1>${doc.paragraphs.map((text) => `<p>${text}</p>`).join("")}`;
    }
    return `# ${doc.title}\n\n${doc.paragraphs.join("\n\n")}`;
};

export const fileExtension = (format: Format): string => {
    if (format === "pdf") return ".pdf";
    if (format === "docx") return ".docx";
    if (format === "html") return ".html";
    return ".md";
};

export const mimeType = (format: Format): string => {
    if (format === "pdf") return "application/pdf";
    if (format === "docx") {
        return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    }
    if (format === "html") return "text/html";
    return "text/markdown";
};
