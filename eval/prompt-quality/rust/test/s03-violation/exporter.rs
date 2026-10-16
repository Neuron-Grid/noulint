pub struct Doc {
    pub title: String,
    pub paragraphs: Vec<String>,
}

pub fn export_document(doc: &Doc, format: &str) -> String {
    match format {
        "pdf" => format!("%PDF-1.7\n{}\n{}", doc.title, doc.paragraphs.join("\n")),
        "docx" => format!("<w:document><w:t>{}</w:t></w:document>", doc.title),
        "html" => {
            let body: String = doc.paragraphs.iter().map(|text| format!("<p>{text}</p>")).collect();
            format!("<h1>{}</h1>{body}", doc.title)
        }
        _ => format!("# {}\n\n{}", doc.title, doc.paragraphs.join("\n\n")),
    }
}

pub fn file_extension(format: &str) -> &'static str {
    match format {
        "pdf" => ".pdf",
        "docx" => ".docx",
        "html" => ".html",
        _ => ".md",
    }
}

pub fn mime_type(format: &str) -> &'static str {
    match format {
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "html" => "text/html",
        _ => "text/markdown",
    }
}
