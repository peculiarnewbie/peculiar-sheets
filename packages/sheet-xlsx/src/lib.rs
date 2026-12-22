//! XLSX conversion for the browser. Documents cross as IronCalc bytes, the
//! format `Workbook.adopt` and `Workbook.snapshot` use in sheet-core.

use std::io::Cursor;

use ironcalc::{base::Model, export::save_xlsx_to_writer, import::load_from_xlsx_bytes};
use wasm_bindgen::prelude::*;

const LANGUAGE: &str = "en";

fn message(error: impl std::fmt::Display) -> JsError {
    JsError::new(&error.to_string())
}

#[wasm_bindgen(js_name = importXlsx)]
pub fn import_xlsx(file: &[u8]) -> Result<Vec<u8>, JsError> {
    let workbook = load_from_xlsx_bytes(file, "Workbook", "en", "UTC").map_err(message)?;
    let model = Model::from_workbook(workbook, LANGUAGE).map_err(message)?;
    Ok(model.to_bytes())
}

#[wasm_bindgen(js_name = exportXlsx)]
pub fn export_xlsx(document: &[u8]) -> Result<Vec<u8>, JsError> {
    let mut model = Model::from_bytes(document, LANGUAGE).map_err(message)?;
    model.evaluate();
    let writer = save_xlsx_to_writer(&model, Cursor::new(Vec::new())).map_err(message)?;
    Ok(writer.into_inner())
}
