use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

const REQUIRED_DOCUMENTS: &[&str] = &[
    "docs/reference/index.md",
    "docs/reference/capabilities.md",
    "docs/reference/library-api.md",
    "docs/reference/plugin-api.md",
    "docs/reference/platform-support.md",
    "docs/reference/mutation-retries.md",
    "docs/reference/test-reports.md",
    "docs/RELEASE_NOTES.md",
];

const REQUIRED_CONTRACTS: &[(&str, &[&str], &[&str])] = &[
    (
        "docs/reference/capabilities.md",
        &[
            "Caller authorization boundary",
            "Source and artifact evidence",
            "Provider-specific coverage",
        ],
        &["Effects, credentials, and important behavior"],
    ),
    (
        "docs/reference/plugin-api.md",
        &["Generated capability context"],
        &["Effect metadata communicates risk but does not grant permission"],
    ),
    (
        "docs/reference/mutation-retries.md",
        &["Recovery for external delivery operations"],
        &["unknown", "Do not blindly"],
    ),
];

#[derive(Default)]
struct Document {
    contents: String,
    anchors: HashSet<String>,
}

fn line_diagnostic(path: &Path, line: usize, message: &str) -> String {
    format!("{}:{line}: {message}", path.display())
}

fn slug(text: &str) -> String {
    let text = strip_inline_markup(text);
    let normalized: String = text
        .chars()
        .flat_map(char::to_lowercase)
        .filter(|ch| !is_combining_mark(*ch))
        .collect();
    let mut result = String::new();
    let mut pending_space = false;
    for ch in normalized.chars() {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            if pending_space && !result.is_empty() {
                result.push('-');
            }
            pending_space = false;
            result.push(ch);
        } else if ch.is_whitespace() {
            pending_space = true;
        }
    }
    result
}

fn is_combining_mark(ch: char) -> bool {
    matches!(ch as u32, 0x0300..=0x036f)
}

fn strip_inline_markup(text: &str) -> String {
    let mut output = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '[' || ch == '!' {
            if ch == '!' && chars.peek() == Some(&'[') {
                chars.next();
            }
            let mut label = String::new();
            let mut found = false;
            for next in chars.by_ref() {
                if next == ']' {
                    found = true;
                    break;
                }
                label.push(next);
            }
            if found {
                if chars.peek() == Some(&'(') {
                    chars.next();
                    for next in chars.by_ref() {
                        if next == ')' {
                            break;
                        }
                    }
                }
                output.push_str(&label);
                continue;
            }
            output.push(ch);
            output.push_str(&label);
            continue;
        }
        if matches!(ch, '`' | '*' | '_' | '~') {
            continue;
        }
        if ch == '<' {
            for next in chars.by_ref() {
                if next == '>' {
                    break;
                }
            }
            continue;
        }
        output.push(ch);
    }
    output.trim().to_owned()
}

fn decode_uri(value: &str) -> Result<String, ()> {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return Err(());
            }
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).map_err(|_| ())?;
            decoded.push(u8::from_str_radix(hex, 16).map_err(|_| ())?);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).map_err(|_| ())
}

fn link_targets(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let mut targets = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] != '[' && !(chars[i] == '!' && chars.get(i + 1) == Some(&'[')) {
            i += 1;
            continue;
        }
        let start = if chars[i] == '!' { i + 1 } else { i };
        let mut j = start + 1;
        while j < chars.len() && chars[j] != ']' {
            j += 1;
        }
        if j + 1 < chars.len() && chars[j + 1] == '(' {
            let mut k = j + 2;
            while k < chars.len() && chars[k].is_whitespace() {
                k += 1;
            }
            let mut target = String::new();
            if k < chars.len() && chars[k] == '<' {
                k += 1;
                while k < chars.len() && chars[k] != '>' {
                    target.push(chars[k]);
                    k += 1;
                }
            } else {
                while k < chars.len() && !chars[k].is_whitespace() && chars[k] != ')' {
                    if chars[k] == '\\' && k + 1 < chars.len() {
                        k += 1;
                    }
                    target.push(chars[k]);
                    k += 1;
                }
            }
            targets.push(target);
            i = k;
        } else {
            i = j.saturating_add(1);
        }
    }
    let trimmed = line.trim();
    if trimmed.starts_with('[') {
        if let Some((_, definition)) = trimmed.split_once("]: ") {
            let target = definition.trim();
            if !target.is_empty() {
                targets.push(target.trim_matches(['<', '>']).to_owned());
            }
        }
    }
    targets
}

fn parse_document(path: &Path, contents: String, diagnostics: &mut Vec<String>) -> Document {
    let mut doc = Document {
        contents,
        anchors: HashSet::new(),
    };
    let mut fence: Option<(char, usize)> = None;
    let mut slugs: HashMap<String, usize> = HashMap::new();
    for (index, line) in doc.contents.lines().enumerate() {
        let number = index + 1;
        if let Some((marker, length)) = fence {
            let trimmed = line.trim_start();
            let count = trimmed.chars().take_while(|ch| *ch == marker).count();
            if trimmed.len() == trimmed.trim_end_matches([' ', '\t']).len()
                && count >= length
                && trimmed.chars().all(|ch| ch == marker || ch.is_whitespace())
            {
                fence = None;
            }
            continue;
        }
        let trimmed = line.trim_start();
        let marker = trimmed.chars().next();
        if matches!(marker, Some('`' | '~')) {
            let marker = marker.unwrap();
            let count = trimmed.chars().take_while(|ch| *ch == marker).count();
            if count >= 3 && line.len() - trimmed.len() <= 3 {
                let info = trimmed.chars().skip(count).collect::<String>();
                if marker == '`' && info.contains('`') {
                    diagnostics.push(line_diagnostic(
                        path,
                        number,
                        "backtick is not allowed in a backtick-fence info string",
                    ));
                }
                if info.trim().is_empty() {
                    diagnostics.push(line_diagnostic(
                        path,
                        number,
                        "fenced code block needs a language",
                    ));
                }
                fence = Some((marker, count));
                continue;
            }
        }
        let level = trimmed.chars().take_while(|ch| *ch == '#').count();
        if (1..=6).contains(&level) {
            let rest = &trimmed[level..];
            if rest.chars().next().is_some_and(char::is_whitespace) {
                let heading = rest.trim().trim_end_matches('#').trim();
                let base = slug(heading);
                let count = slugs.entry(base.clone()).or_default();
                let anchor = if *count == 0 {
                    base
                } else {
                    format!("{base}-{}", *count)
                };
                *count += 1;
                doc.anchors.insert(anchor);
                continue;
            }
        }
        for attr in ["id=\"", "id='", "name=\"", "name='"] {
            if let Some(start) = line.find(attr) {
                let value = &line[start + attr.len()..];
                let quote = attr.chars().last().unwrap();
                if let Some(end) = value.find(quote) {
                    doc.anchors.insert(value[..end].to_owned());
                }
            }
        }
    }
    if fence.is_some() {
        diagnostics.push(line_diagnostic(
            path,
            doc.contents.lines().count(),
            "unclosed fenced code block",
        ));
    }
    doc
}

fn is_external_target(target: &str) -> bool {
    if target.starts_with("//") {
        return true;
    }
    let Some((scheme, _)) = target.split_once(':') else {
        return false;
    };
    let mut characters = scheme.chars();
    let Some(first) = characters.next() else {
        return false;
    };
    first.is_ascii_alphabetic()
        && characters.all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '+' | '.' | '-')
        })
}
fn inspect_target(
    root: &Path,
    source: &Path,
    line: usize,
    raw: &str,
    docs: &HashMap<PathBuf, Document>,
    diagnostics: &mut Vec<String>,
) {
    let label = line_diagnostic(source, line, "");
    let target = raw.trim().trim_matches('<').trim_matches('>');
    if target.is_empty() {
        diagnostics.push(format!("{label} Markdown link has an empty target"));
        return;
    }
    if is_external_target(target) {
        return;
    }
    let (path_part, fragment) = target.split_once('#').unwrap_or((target, ""));
    let path_part = path_part.split('?').next().unwrap_or("");
    let decoded_path = match decode_uri(path_part) {
        Ok(path) => path,
        Err(()) => {
            diagnostics.push(format!(
                "{label} link target has invalid percent encoding: {target}"
            ));
            return;
        }
    };
    let decoded_fragment = match decode_uri(fragment) {
        Ok(fragment) => fragment,
        Err(()) => {
            diagnostics.push(format!(
                "{label} link target has invalid percent encoding: {target}"
            ));
            return;
        }
    };
    let target_path = if decoded_path.is_empty() {
        source.to_path_buf()
    } else {
        source.parent().unwrap_or(Path::new("")).join(decoded_path)
    };
    let Some(normalized) = normalize_path(&target_path) else {
        diagnostics.push(format!(
            "{label} internal link escapes the repository: {target}"
        ));
        return;
    };
    let absolute = root.join(&normalized);
    if !absolute.is_file() && !absolute.is_dir() {
        diagnostics.push(format!(
            "{label} internal link target does not exist: {target}"
        ));
        return;
    }
    if !decoded_fragment.is_empty()
        && absolute
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
    {
        if let Some(doc) = docs.get(&normalized) {
            if !doc.anchors.contains(&decoded_fragment) {
                diagnostics.push(format!("{label} heading anchor does not exist: {target}"));
            }
        }
    }
}

fn normalize_path(path: &Path) -> Option<PathBuf> {
    let mut result = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                if !result.pop() {
                    return None;
                }
            }
            Component::Normal(part) => result.push(part),
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(result)
}

fn strip_inline_code(line: &str) -> String {
    let mut output = String::with_capacity(line.len());
    let mut remaining = line;
    while let Some(opening) = remaining.find('`') {
        let run_length = remaining[opening..]
            .bytes()
            .take_while(|byte| *byte == b'`')
            .count();
        let content_start = opening + run_length;
        let code = &remaining[content_start..];
        let delimiter = "`".repeat(run_length);
        let closing = code.match_indices(&delimiter).find_map(|(index, _)| {
            let before_is_backtick = index > 0 && code.as_bytes()[index - 1] == b'`';
            let after = index + run_length;
            let after_is_backtick = code.as_bytes().get(after) == Some(&b'`');
            (!before_is_backtick && !after_is_backtick).then_some(index)
        });
        output.push_str(&remaining[..opening]);
        if let Some(closing) = closing {
            remaining = &code[closing + run_length..];
        } else {
            output.push_str(&remaining[opening..content_start]);
            remaining = &remaining[content_start..];
        }
    }
    output.push_str(remaining);
    output
}

fn run_gate(root: &Path) -> Vec<String> {
    let mut diagnostics = Vec::new();
    let docs_root = root.join("docs");
    let mut paths = Vec::new();
    if docs_root.is_dir() {
        let mut pending = vec![docs_root.clone()];
        while let Some(directory) = pending.pop() {
            if let Ok(entries) = fs::read_dir(directory) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        pending.push(path);
                    } else if path
                        .extension()
                        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
                    {
                        paths.push(path);
                    }
                }
            }
        }
    }
    paths.sort();
    if paths.is_empty() {
        diagnostics.push("docs: no Markdown documents found".to_owned());
    }
    let mut documents = HashMap::new();
    for absolute in &paths {
        let relative = absolute.strip_prefix(root).unwrap().to_path_buf();
        match fs::read_to_string(absolute) {
            Ok(contents) => {
                let doc = parse_document(&relative, contents, &mut diagnostics);
                documents.insert(relative, doc);
            }
            Err(error) => diagnostics.push(format!(
                "{}: unable to read document: {error}",
                relative.display()
            )),
        }
    }
    for required in REQUIRED_DOCUMENTS {
        if !documents.contains_key(Path::new(required)) {
            diagnostics.push(format!("{required}: required project document is missing"));
        }
    }
    for (path, headings, phrases) in REQUIRED_CONTRACTS {
        if let Some(doc) = documents.get(Path::new(path)) {
            for heading in *headings {
                if !doc.contents.contains(&format!("## {heading}")) {
                    diagnostics.push(format!(
                        "{path}: required handwritten contract section is missing: {heading}"
                    ));
                }
            }
            for phrase in *phrases {
                if !doc.contents.contains(phrase) {
                    diagnostics.push(format!(
                        "{path}: missing required contract phrase: {phrase}"
                    ));
                }
            }
        }
    }
    for (path, doc) in &documents {
        let mut in_fence = false;
        let mut fence_char = ' ';
        let mut fence_len = 0usize;
        for (index, line) in doc.contents.lines().enumerate() {
            let trimmed = line.trim_start();
            if in_fence {
                let count = trimmed.chars().take_while(|ch| *ch == fence_char).count();
                if count >= fence_len && trimmed.chars().skip(count).all(char::is_whitespace) {
                    in_fence = false;
                }
                continue;
            }
            let marker = trimmed.chars().next();
            if matches!(marker, Some('`' | '~')) {
                let ch = marker.unwrap();
                let count = trimmed.chars().take_while(|item| *item == ch).count();
                if count >= 3 && line.len() - trimmed.len() <= 3 {
                    in_fence = true;
                    fence_char = ch;
                    fence_len = count;
                    continue;
                }
            }
            let visible_line = strip_inline_code(line);
            for target in link_targets(&visible_line) {
                inspect_target(root, path, index + 1, &target, &documents, &mut diagnostics);
            }
        }
    }
    diagnostics
}

#[test]
fn documentation_index_and_links_are_valid() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let diagnostics = run_gate(root);
    assert!(
        diagnostics.is_empty(),
        "documentation checks failed:\n{}",
        diagnostics.join("\n")
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_FIXTURE_ID: AtomicU64 = AtomicU64::new(0);

    fn fixture() -> PathBuf {
        let id = NEXT_FIXTURE_ID.fetch_add(1, Ordering::Relaxed);
        let base =
            std::env::temp_dir().join(format!("documentation-gate-{}-{id}", std::process::id()));
        fs::create_dir_all(base.join("docs")).unwrap();
        base
    }

    #[test]
    fn checks_missing_files_and_fragments_and_duplicate_heading_slugs() {
        let root = fixture();
        let contents = concat!(
            "# Title\n\n## Cafe\u{301}\n\n## Cafe\u{301}\n\n",
            "[missing](absent.md)\n[fragment](b.md#nope)\n"
        );
        fs::write(root.join("docs/a.md"), contents).unwrap();
        fs::write(root.join("docs/b.md"), "# Other\n").unwrap();
        let diagnostics = run_gate(&root);
        assert!(
            diagnostics
                .iter()
                .any(|item| { item.contains("internal link target does not exist: absent.md") })
        );
        assert!(
            diagnostics
                .iter()
                .any(|item| { item.contains("heading anchor does not exist: b.md#nope") })
        );
        let duplicate_headings = concat!("# Title\n", "## Cafe\u{301}\n", "## Cafe\u{301}\n");
        let parsed = parse_document(
            Path::new("docs/a.md"),
            duplicate_headings.to_owned(),
            &mut Vec::new(),
        );
        assert!(parsed.anchors.contains("cafe"));
        assert!(parsed.anchors.contains("cafe-1"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn ignores_links_inside_fenced_code_and_external_urls() {
        let root = fixture();
        let contents = concat!(
            "# Title\n\n",
            "```ts\n[bad](missing.md)\n```\n\n",
            "`[inline](missing-inline.md)`\n\n",
            "[web](https://example.com)\n",
        );
        fs::write(root.join("docs/a.md"), contents).unwrap();
        let diagnostics = run_gate(&root);
        assert!(!diagnostics.iter().any(|item| item.contains("missing.md")));
        assert!(
            !diagnostics
                .iter()
                .any(|item| item.contains("https://example.com"))
        );
        assert!(
            !diagnostics
                .iter()
                .any(|item| item.contains("missing-inline.md"))
        );
        let _ = fs::remove_dir_all(root);
    }
}
