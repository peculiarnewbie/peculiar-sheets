//! XLSX conversion for the browser. Documents cross as IronCalc bytes, the
//! format `Workbook.adopt` and `Workbook.snapshot` use in sheet-core.

use std::io::{Cursor, Read, Write};

use ironcalc::{
    base::{
        Model,
        types::{SheetState, Workbook},
    },
    export::save_xlsx_to_writer,
    import::load_from_xlsx_bytes,
};
use wasm_bindgen::prelude::*;
use zip::{ZipArchive, ZipWriter, result::ZipError, write::SimpleFileOptions};

const LANGUAGE: &str = "en";

fn message(error: impl std::fmt::Display) -> JsError {
    JsError::new(&error.to_string())
}

#[wasm_bindgen(getter_with_clone)]
pub struct Import {
    pub document: Vec<u8>,
    /// What the file holds that the document cannot, such as "charts", for people to read.
    pub dropped: Vec<String>,
    /// What the document holds and gives back to Excel, but the app does not show.
    pub unseen: Vec<String>,
    /// What was hidden and no longer is, because nobody could bring it back.
    pub revealed: Vec<String>,
}

#[wasm_bindgen(js_name = importXlsx)]
pub fn import_xlsx(file: &[u8]) -> Result<Import, JsError> {
    let mut archive = ZipArchive::new(Cursor::new(file)).map_err(message)?;
    let Findings {
        dropped,
        unseen,
        is_filtered,
    } = inspect(&mut archive).map_err(message)?;
    let readable = without_comments(&mut archive).map_err(message)?;
    let source = readable.as_deref().unwrap_or(file);
    let mut workbook = load_from_xlsx_bytes(source, "Workbook", "en", "UTC").map_err(message)?;
    let revealed = reveal(&mut workbook, is_filtered);
    let model = Model::from_workbook(workbook, LANGUAGE).map_err(message)?;
    Ok(Import {
        document: model.to_bytes(),
        dropped,
        unseen,
        revealed,
    })
}

#[wasm_bindgen(js_name = exportXlsx)]
pub fn export_xlsx(document: &[u8]) -> Result<Vec<u8>, JsError> {
    let mut model = Model::from_bytes(document, LANGUAGE).map_err(message)?;
    model.evaluate();
    let writer = save_xlsx_to_writer(&model, Cursor::new(Vec::new())).map_err(message)?;
    Ok(writer.into_inner())
}

type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;

fn read_part(archive: &mut Archive, name: &str) -> Result<String, ZipError> {
    let mut bytes = Vec::new();
    archive.by_name(name)?.read_to_end(&mut bytes)?;
    Ok(String::from_utf8(bytes)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned()))
}

fn part_names(archive: &Archive) -> Result<Vec<String>, ZipError> {
    archive
        .file_names()
        .map(|name| name.map(|name| name.into_owned()))
        .collect()
}

/// Whether an element occurs, with or without a namespace prefix.
fn has_element(xml: &str, name: &str) -> bool {
    xml.match_indices(name).any(|(at, _)| {
        let before = xml[..at].rfind('<').map(|open| &xml[open + 1..at]);
        let is_start = before.is_some_and(|prefix| {
            prefix.is_empty()
                || prefix
                    .strip_suffix(':')
                    .is_some_and(|prefix| prefix.chars().all(char::is_alphanumeric))
        });
        let ends = xml[at + name.len()..].starts_with([' ', '>', '/', '\n', '\r', '\t']);
        is_start && ends
    })
}

struct Findings {
    dropped: Vec<String>,
    unseen: Vec<String>,
    /// Whether a filter hides rows.
    is_filtered: bool,
}

fn inspect(archive: &mut Archive) -> Result<Findings, ZipError> {
    const PARTS: [(&str, &str); 5] = [
        ("xl/charts/chart", "charts"),
        ("xl/media/", "images"),
        ("xl/pivotTables/", "pivot tables"),
        ("xl/tables/", "table styles"),
        ("xl/slicers/", "slicers"),
    ];
    const ELEMENTS: [(&str, &str); 3] = [
        ("dataValidation", "dropdowns and other input rules"),
        ("autoFilter", "filters"),
        ("sheetProtection", "sheet protection"),
    ];
    const UNSEEN: [(&str, &str); 2] = [("dataBar", "data bars"), ("iconSet", "icon sets")];
    let names = part_names(archive)?;
    let mut found: Vec<&str> = Vec::new();
    let mut unseen: Vec<&str> = Vec::new();
    let mut is_filtered = false;
    // Where comments are kept differs between programs, but not what the part is called.
    if names.iter().any(|name| {
        let file = name.rsplit('/').next().unwrap_or(name).to_lowercase();
        file.starts_with("comment") && file.ends_with(".xml")
    }) {
        found.push("comments");
    }
    for (prefix, label) in PARTS {
        if names.iter().any(|name| name.starts_with(prefix)) {
            found.push(label);
        }
    }
    for name in names.iter().filter(|name| name.ends_with(".xml")) {
        let is_sheet = name.starts_with("xl/worksheets/");
        if !is_sheet && !name.starts_with("xl/tables/") {
            continue;
        }
        let part = read_part(archive, name)?;
        is_filtered |= has_element(&part, "filterColumn");
        if !is_sheet {
            continue;
        }
        for (elements, list) in [(&ELEMENTS[..], &mut found), (&UNSEEN[..], &mut unseen)] {
            for (element, label) in elements {
                if !list.contains(label) && has_element(&part, element) {
                    list.push(label);
                }
            }
        }
    }
    let owned = |list: Vec<&str>| list.into_iter().map(str::to_owned).collect();
    Ok(Findings {
        dropped: owned(found),
        unseen: owned(unseen),
        is_filtered,
    })
}

/// Leaves out the relationships whose type ends like this.
fn without_relationships(xml: &str, ending: &str) -> String {
    let mut kept = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(start) = rest.find("<Relationship ") {
        let Some(length) = rest[start..].find('>').map(|end| end + 1) else {
            break;
        };
        let element = &rest[start..start + length];
        let is_unwanted = ["\"", "'"]
            .iter()
            .any(|quote| element.contains(&format!("{ending}{quote}")));
        kept.push_str(&rest[..start]);
        if !is_unwanted {
            kept.push_str(element);
        }
        rest = &rest[start + length..];
        if is_unwanted && !element.ends_with("/>") {
            rest = rest
                .find("</Relationship>")
                .map_or(rest, |end| &rest[end + "</Relationship>".len()..]);
        }
    }
    kept.push_str(rest);
    kept
}

/// The file with nothing pointing at its comments, if anything did. IronCalc has no use
/// for them, and refuses files that say where they are from the root, as openpyxl does.
fn without_comments(archive: &mut Archive) -> Result<Option<Vec<u8>>, ZipError> {
    let names = part_names(archive)?;
    let mut changed: Vec<(String, String)> = Vec::new();
    for name in names {
        if !name.starts_with("xl/worksheets/_rels/") {
            continue;
        }
        let xml = read_part(archive, &name)?;
        let kept = without_relationships(&xml, "/comments");
        if kept.len() != xml.len() {
            changed.push((name, kept));
        }
    }
    if changed.is_empty() {
        return Ok(None);
    }
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..archive.len() {
        let part = archive.by_index_raw(index)?;
        let part_name = part.name()?.into_owned();
        match changed.iter().find(|(name, _)| *name == part_name) {
            Some((name, xml)) => {
                writer.start_file(name.as_str(), SimpleFileOptions::default())?;
                writer.write_all(xml.as_bytes())?;
            }
            None => writer.raw_copy_file(part)?,
        }
    }
    Ok(Some(writer.finish()?.into_inner()))
}

/// Shows hidden sheets, and rows hidden by a filter that is not imported. Says what it was.
/// Files do not tell which rows a filter hides, so with one all hidden rows are shown.
fn reveal(workbook: &mut Workbook, is_filtered: bool) -> Vec<String> {
    let mut sheets = false;
    let mut rows = false;
    for sheet in &mut workbook.worksheets {
        if sheet.state != SheetState::Visible {
            sheet.state = SheetState::Visible;
            sheets = true;
        }
        // Some programs hide with a size of nothing. Those get the default size, or they
        // would stay out of sight whatever people do.
        for row in &mut sheet.rows {
            if row.hidden && row.height <= 0.0 {
                row.height = 15.0;
                row.custom_height = false;
            }
            if is_filtered && row.hidden {
                row.hidden = false;
                rows = true;
            }
        }
        for col in &mut sheet.cols {
            if col.hidden && col.width <= 0.0 {
                col.custom_width = false;
            }
        }
    }
    [(sheets, "sheets"), (rows, "rows")]
        .into_iter()
        .filter(|(found, _)| *found)
        .map(|(_, name)| name.to_owned())
        .collect()
}
