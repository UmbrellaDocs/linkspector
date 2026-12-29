//! Parses Markdown with Comrak, and returns the parts that Linkspector needs
//! as JSON, in the shape of an mdast tree (https://github.com/syntax-tree/mdast):
//!
//! - links, images, and definitions, with their positions
//! - headings, with the text that their anchors are made from
//! - the text in links
//! - HTML, for anchors and for comments that turn checking off
//! - text that may have a URL or an email address that Comrak didn't link
//!
//! Containers, such as lists and tables, are left out, and their contents are
//! added to their parent.

use comrak::nodes::{Node, NodeValue, Sourcepos};
use comrak::{Arena, Options, parse_document};
use std::fmt::Write;

/// Reserves memory for the Markdown. Pass it to `parse`, which frees it.
#[unsafe(no_mangle)]
pub extern "C" fn allocate(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()).cast()
}

/// Parses UTF-8 text. Returns a result to read with `result_address` and
/// `result_length`, and then pass to `release`.
///
/// # Safety
/// `text` has to come from `allocate`, with the same `length`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn parse(text: *mut u8, length: usize) -> *mut Vec<u8> {
    let bytes = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(text, length)) };
    let json = to_json(&String::from_utf8_lossy(&bytes));
    Box::into_raw(Box::new(json.into_bytes()))
}

/// The address of the JSON.
///
/// # Safety
/// `result` has to come from `parse`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn result_address(result: *const Vec<u8>) -> *const u8 {
    unsafe { (*result).as_ptr() }
}

/// The length of the JSON in bytes.
///
/// # Safety
/// `result` has to come from `parse`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn result_length(result: *const Vec<u8>) -> usize {
    unsafe { (*result).len() }
}

/// Frees a result.
///
/// # Safety
/// `result` has to come from `parse`, and can't be used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release(result: *mut Vec<u8>) {
    drop(unsafe { Box::from_raw(result) });
}

fn options() -> Options<'static> {
    let mut options = Options::default();
    options.extension.autolink = true;
    options.extension.footnotes = true;
    options.extension.strikethrough = true;
    options.extension.table = true;
    options.extension.tasklist = true;
    options.parse.leave_footnote_definitions = true;
    options.parse.leave_link_reference_definitions = true;
    options
}

fn to_json(text: &str) -> String {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let arena = Arena::new();
    // Comrak misses some definitions that end with the file
    let root = if text.ends_with('\n') {
        parse_document(&arena, text, &options())
    } else {
        parse_document(&arena, &format!("{text}\n"), &options())
    };
    let mut writer = Writer {
        lines: Lines::new(text),
        json: String::from(r#"{"type":"root","children":["#),
    };
    writer.write_blocks(root);
    writer.json.push_str("]}");
    writer.json
}

/// Whether text may have a URL or an email address. This only has to rule out
/// most text, since JavaScript looks for them.
fn may_have_autolink(text: &str) -> bool {
    text.contains('@')
        || text.contains("://")
        || text
            .as_bytes()
            .windows(4)
            .any(|window| window.eq_ignore_ascii_case(b"www."))
}

/// The start of each line, in bytes and in UTF-16 code units, which JavaScript
/// counts in.
struct Lines<'t> {
    text: &'t str,
    starts: Vec<(usize, usize)>,
    /// The last point that `point` converted, to count from: its line, and
    /// its distance from the start of the line in bytes and in code units.
    last: (usize, usize, usize),
}

impl<'t> Lines<'t> {
    fn new(text: &'t str) -> Self {
        let bytes = text.as_bytes();
        let mut starts = vec![(0, 0)];
        let mut units = 0;
        for (index, character) in text.char_indices() {
            units += character.len_utf16();
            let ends_line =
                character == '\n' || (character == '\r' && bytes.get(index + 1) != Some(&b'\n'));
            if ends_line {
                starts.push((index + 1, units));
            }
        }
        Lines {
            text,
            starts,
            last: (0, 0, 0),
        }
    }

    /// The byte at a 1-based line and column.
    fn byte(&self, line: usize, column: usize) -> Option<u8> {
        let (start, _) = self.starts.get(line.checked_sub(1)?)?;
        let index = start + column.checked_sub(1)?;
        self.text.as_bytes().get(index).copied()
    }

    /// Converts a 1-based line and a number of bytes before a point on it to a
    /// column and an offset in UTF-16 code units.
    fn point(&mut self, line: usize, bytes: usize) -> (usize, usize) {
        let Some(&(start, units)) = self.starts.get(line.saturating_sub(1)) else {
            return (1, 0);
        };
        let end = self.text.floor_char_boundary(start + bytes) - start;
        // Count from the last point if it is closer than the start of the line,
        // so that a long line isn't read again for each point on it
        let (from, from_units) = match self.last {
            (last_line, last_bytes, last_units)
                if last_line == line && last_bytes.abs_diff(end) < end =>
            {
                (last_bytes, last_units)
            }
            _ => (0, 0),
        };
        let count = |from, to| self.text[start + from..start + to].encode_utf16().count();
        let before = if from <= end {
            from_units + count(from, end)
        } else {
            from_units - count(end, from)
        };
        self.last = (line, end, before);
        (before + 1, units + before)
    }
}

struct Writer<'t> {
    lines: Lines<'t>,
    json: String,
}

impl<'t> Writer<'t> {
    /// Writes the parts of a document that Linkspector needs. This doesn't
    /// recurse, since the nesting of blocks has no limit.
    fn write_blocks<'a>(&mut self, root: Node<'a>) {
        let mut next = root.first_child();
        while let Some(node) = next {
            let is_written = self.write_node(node);
            let child = if is_written { None } else { node.first_child() };
            next = child.or_else(|| {
                node.ancestors()
                    .take_while(|ancestor| !ancestor.same_node(root))
                    .find_map(|ancestor| ancestor.next_sibling())
            });
        }
    }

    /// Writes a node with its contents, or returns false if it isn't needed.
    fn write_node<'a>(&mut self, node: Node<'a>) -> bool {
        let data = node.data();
        match &data.value {
            NodeValue::Heading(_) => {
                self.start_node("heading");
                self.write_position(data.sourcepos);
                self.write_children(node);
            }
            NodeValue::Link(link) if link.reference.is_some() => {
                self.start_node("linkReference");
                self.write_children(node);
            }
            NodeValue::Image(image) if image.reference.is_some() => {
                self.start_node("imageReference");
            }
            NodeValue::Link(link) if self.is_unwanted_autolink(&link.url, data.sourcepos) => {
                // Not another type, so that JavaScript doesn't link it again
                self.start_node("linkReference");
                self.write_children(node);
            }
            NodeValue::Link(link) => {
                self.start_node("link");
                self.write_target(&link.url, &link.title);
                self.write_position(data.sourcepos);
                self.write_children(node);
            }
            NodeValue::Image(image) => {
                self.start_node("image");
                self.write_target(&image.url, &image.title);
                self.write_alt(node);
                self.write_position(data.sourcepos);
            }
            NodeValue::LinkReferenceDefinition(definition) => {
                self.start_node("definition");
                self.write_target(&definition.url, &definition.title);
                self.write_position(data.sourcepos);
            }
            NodeValue::HtmlBlock(html) => {
                self.write_literal("html", html.literal.trim_end_matches('\n'));
                self.write_position(data.sourcepos);
            }
            NodeValue::HtmlInline(html) => {
                self.write_literal("html", html);
                self.write_position(data.sourcepos);
            }
            NodeValue::Text(text) if may_have_autolink(text) => {
                self.write_literal("text", text);
                self.write_position(data.sourcepos);
            }
            _ => return false,
        }
        self.json.push('}');
        true
    }

    /// Writes the contents of a heading or a link, with its text.
    fn write_children<'a>(&mut self, parent: Node<'a>) {
        self.json.push_str(r#","children":["#);
        let mut text = String::new();
        let mut position = Sourcepos::default();
        for node in parent.children() {
            let data = node.data();
            let value = match &data.value {
                NodeValue::Text(value) => value,
                NodeValue::SoftBreak => "\n",
                _ => {
                    self.write_text(&mut text, position);
                    self.write_inline(node);
                    continue;
                }
            };
            if text.is_empty() {
                position = data.sourcepos;
            }
            position.end = data.sourcepos.end;
            text.push_str(value);
        }
        self.write_text(&mut text, position);
        self.json.push(']');
    }

    fn write_text(&mut self, text: &mut String, position: Sourcepos) {
        if !text.is_empty() {
            self.write_literal("text", text);
            self.write_position(position);
            self.json.push('}');
        }
        text.clear();
    }

    /// Whether Comrak linked a bare address that remark doesn't link: one with
    /// another scheme, such as `ftp://`, or the `git@example.com` in
    /// `ssh://git@example.com/`.
    fn is_unwanted_autolink(&self, url: &str, position: Sourcepos) -> bool {
        let line = position.start.line;
        let column = position.start.column;
        if matches!(self.lines.byte(line, column), Some(b'[' | b'<')) {
            return false;
        }
        if url.starts_with("mailto:") {
            return column > 1 && self.lines.byte(line, column - 1) == Some(b'/');
        }
        // Schemes can be in uppercase
        url.split_once("://").is_some_and(|(scheme, _)| {
            !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https")
        })
    }

    fn write_inline<'a>(&mut self, node: Node<'a>) {
        if self.write_node(node) {
            return;
        }
        match &node.data().value {
            NodeValue::Code(code) => self.write_literal("inlineCode", &code.literal),
            NodeValue::LineBreak => self.start_node("break"),
            NodeValue::FootnoteReference(_) => self.start_node("footnoteReference"),
            value => {
                self.start_node(match value {
                    NodeValue::Emph(_) => "emphasis",
                    NodeValue::Strong(_) => "strong",
                    NodeValue::Strikethrough(_) => "delete",
                    _ => "inline",
                });
                self.write_children(node);
            }
        }
        self.json.push('}');
    }

    /// Starts an object, and leaves it open for more properties.
    fn start_node(&mut self, kind: &str) {
        if self.json.ends_with('}') {
            self.json.push(',');
        }
        self.json.push_str(r#"{"type":""#);
        self.json.push_str(kind);
        self.json.push('"');
    }

    fn write_literal(&mut self, kind: &str, value: &str) {
        self.start_node(kind);
        self.write_property("value", value);
    }

    fn write_target(&mut self, url: &str, title: &str) {
        self.write_property("url", url);
        if title.is_empty() {
            self.json.push_str(r#","title":null"#);
        } else {
            self.write_property("title", title);
        }
    }

    fn write_alt<'a>(&mut self, image: Node<'a>) {
        let mut alt = String::new();
        for node in image.descendants() {
            match &node.data().value {
                NodeValue::Text(text) => alt.push_str(text),
                NodeValue::Code(code) => alt.push_str(&code.literal),
                NodeValue::SoftBreak | NodeValue::LineBreak => alt.push('\n'),
                _ => {}
            }
        }
        self.write_property("alt", &alt);
    }

    fn write_position(&mut self, position: Sourcepos) {
        let start = position.start;
        let end = position.end;
        // Comrak's end is the last byte, and mdast's is the point after it
        let (start_column, start_offset) =
            self.lines.point(start.line, start.column.saturating_sub(1));
        let (end_column, end_offset) = self.lines.point(end.line, end.column);
        write!(
            self.json,
            concat!(
                r#","position":{{"start":{{"line":{},"column":{},"offset":{}}},"#,
                r#""end":{{"line":{},"column":{},"offset":{}}}}}"#
            ),
            start.line, start_column, start_offset, end.line, end_column, end_offset
        )
        .expect("writing to a string can't fail");
    }

    fn write_property(&mut self, name: &str, value: &str) {
        write!(self.json, r#","{name}":""#).expect("writing to a string can't fail");
        for character in value.chars() {
            match character {
                '"' => self.json.push_str("\\\""),
                '\\' => self.json.push_str("\\\\"),
                '\0'..='\x1f' => write!(self.json, "\\u{:04x}", character as u32)
                    .expect("writing to a string can't fail"),
                _ => self.json.push(character),
            }
        }
        self.json.push('"');
    }
}
