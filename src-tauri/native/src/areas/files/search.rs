//! Search in files with ripgrep's own parts (ignore, grep-regex, grep-searcher, grep-printer), set as ripgrep sets them
//! for the options Akron uses. Two forms: `hits` sends matches as events, the others give ripgrep's text at the end.

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use grep_matcher::Matcher;
use grep_printer::{StandardBuilder, SummaryBuilder, SummaryKind};
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::overrides::OverrideBuilder;
use ignore::types::TypesBuilder;
use ignore::{WalkBuilder, WalkState};
use serde_json::{json, Value};

use super::{close, open, strings, Run};
use crate::call::{In, Out, Reply};

/// The longest line (or, across lines, the largest file) one thread keeps in memory. ripgrep has no such limit, but it
/// is a program of its own; here it would be Akron's memory. Node then asks ripgrep instead (`big`).
pub const HEAP: usize = 64 << 20;
/// Hits wait this long for others, so that Node gets lists and not one event for each.
const GATHER: Duration = Duration::from_millis(25);
const MAX_ERRORS: usize = 20;
/// What grep-searcher reads at a time.
const BUFFER: usize = 64 << 10;

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Hits,
    Content,
    Files,
    Count,
}

struct Spec {
    cwd: PathBuf,
    target: PathBuf,
    pattern: String,
    fixed: bool,
    ignore_case: bool,
    word: bool,
    multiline: bool,
    mode: Mode,
    context: usize,
    globs: Vec<String>,
    kind: Option<String>,
    hidden: bool,
    max_count: Option<u64>,
    max_filesize: Option<u64>,
    max_out: usize,
    max_text: usize,
    trim: bool,
    /// Look at a file that was named itself in one piece, as ripgrep does on this system.
    whole: bool,
}

/// Starts a search and gives its number. Then come `hits { id, h: [[path, line, column, text]] }` and at the end
/// `done { id, matched, errors, big, full }` with the text as bytes, or `done { id, error }`.
pub fn search(i: &In, out: &Out) -> Reply {
    let num = |k: &str| i.args.get(k).and_then(Value::as_u64);
    let s = Spec {
        cwd: i.str("cwd")?.into(),
        target: i.str("target")?.into(),
        pattern: i.str("pattern")?.into(),
        fixed: i.flag("fixed"),
        ignore_case: i.flag("ignoreCase"),
        word: i.flag("word"),
        multiline: i.flag("multiline"),
        mode: match i.str("mode")? {
            "hits" => Mode::Hits,
            "content" => Mode::Content,
            "files" => Mode::Files,
            "count" => Mode::Count,
            m => return Err(format!("no search mode '{m}'")),
        },
        context: num("context").unwrap_or(0) as usize,
        globs: strings(i, "globs").into_iter().map(String::from).collect(),
        kind: i.opt_str("type").map(String::from),
        hidden: i.flag("hidden"),
        max_count: num("maxCount"),
        max_filesize: num("maxFilesize"),
        max_out: num("maxOut").unwrap_or(8 << 20) as usize,
        max_text: num("maxText").unwrap_or(300) as usize,
        trim: i.flag("trim"),
        whole: i.args.get("whole").and_then(Value::as_bool).unwrap_or(cfg!(not(target_os = "macos"))),
    };
    let (id, run) = open(num("maxHits").unwrap_or(i64::MAX as u64) as i64);
    let out = out.clone();
    let started = std::thread::Builder::new().name("akron-search".into()).spawn(move || {
        // A fault inside is this search's error (call.rs does the same for what runs on the caller's thread).
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| go(&s, id, &run, &out)));
        close(id);
        match r.unwrap_or_else(|_| Err("the search failed inside".into())) {
            Ok((v, bytes)) => out.event_bytes("done", v, bytes),
            Err(e) => out.event("done", json!({ "id": id, "error": e })),
        }
    });
    if let Err(e) = started {
        close(id);
        return Err(e.to_string());
    }
    Ok(json!({ "id": id }).into())
}

fn matcher(s: &Spec) -> Result<RegexMatcher, String> {
    let mut b = RegexMatcherBuilder::new();
    b.multi_line(true).unicode(true).octal(false).fixed_strings(s.fixed).case_insensitive(s.ignore_case).word(s.word);
    if !s.multiline {
        b.line_terminator(Some(b'\n')).dot_matches_new_line(false);
    }
    b.ban_byte(Some(0));
    b.build_many(&[&s.pattern]).map_err(|e| {
        let e = e.to_string();
        if e.contains("backreferences are not supported") || e.contains("look-around, including look-ahead") {
            return format!("{e}\n\nConsider enabling PCRE2 with the --pcre2 flag, which can handle backreferences\nand look-around.");
        }
        if e.contains("the literal") && e.contains("not allowed") {
            return format!("{e}\n\nConsider enabling multiline mode with the --multiline flag (or -U for short).\nWhen multiline mode is enabled, new line characters can be matched.");
        }
        e
    })
}

fn walker(s: &Spec) -> Result<WalkBuilder, String> {
    let mut globs = OverrideBuilder::new(&s.cwd);
    for g in &s.globs {
        globs.add(g).map_err(|e| e.to_string())?;
    }
    let mut types = TypesBuilder::new();
    types.add_defaults();
    if let Some(t) = &s.kind {
        types.select(t);
    }
    let mut w = WalkBuilder::new(&s.target);
    w.current_dir(&s.cwd)
        .max_filesize(s.max_filesize)
        .threads(std::thread::available_parallelism().map_or(1, |n| n.get()).min(12))
        .overrides(globs.build().map_err(|e| e.to_string())?)
        .types(types.build().map_err(|e| e.to_string())?)
        .hidden(!s.hidden);
    w.add_custom_ignore_filename(".rgignore");
    Ok(w)
}

/// A file being read: every read looks whether the search still wants it, and whether hits of others wait to be sent,
/// so a large file holds up neither.
struct Reading<'a>(std::fs::File, &'a Shared<'a>, usize);
impl Read for Reading<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.1.run.stopped() {
            return Ok(0);
        }
        if self.1.waiting.load(Ordering::Relaxed) {
            self.1.send(&mut vec![], false);
        }
        let n = self.0.read(buf)?;
        self.2 += n;
        Ok(n)
    }
}

/// What all threads of one search share.
struct Shared<'a> {
    id: u64,
    run: &'a Run,
    out: &'a Out,
    errors: Mutex<Vec<String>>,
    big: AtomicBool,
    matched: AtomicBool,
    full: AtomicBool,
    size: AtomicUsize,
    texts: Mutex<Vec<(PathBuf, Vec<u8>)>>, // (path, its text)
    hits: Mutex<(Vec<Value>, Instant)>,
    waiting: AtomicBool, // hits stand in `hits`
}

impl Shared<'_> {
    fn error(&self, e: impl std::fmt::Display) {
        let mut v = self.errors.lock().unwrap();
        if v.len() < MAX_ERRORS {
            v.push(e.to_string());
        }
    }
    fn send(&self, more: &mut Vec<Value>, now: bool) {
        let mut h = self.hits.lock().unwrap();
        h.0.append(more);
        if !h.0.is_empty() && (now || h.1.elapsed() >= GATHER || h.0.len() >= 1000) {
            let list = std::mem::take(&mut h.0);
            h.1 = Instant::now();
            self.out.event("hits", json!({ "id": self.id, "h": list }));
        }
        self.waiting.store(!h.0.is_empty(), Ordering::Relaxed);
    }
}

fn go(s: &Spec, id: u64, run: &Arc<Run>, out: &Out) -> Result<(Value, Vec<u8>), String> {
    let re = matcher(s)?;
    let walk = walker(s)?;
    let one = s.target.is_file();
    if one && s.mode == Mode::Hits {
        return Err(format!("{} is not a folder", s.target.display()));
    }
    let mut b = SearcherBuilder::new();
    b.max_matches(s.max_count).line_number(true).multi_line(s.multiline).heap_limit(Some(HEAP)).before_context(s.context).after_context(s.context);
    let long_ago = Instant::now().checked_sub(GATHER).unwrap_or_else(Instant::now); // the first hits go at once
    let sh = Shared {
        id,
        run,
        out,
        errors: Mutex::new(vec![]),
        big: AtomicBool::new(false),
        matched: AtomicBool::new(false),
        full: AtomicBool::new(false),
        size: AtomicUsize::new(0),
        texts: Mutex::new(vec![]),
        hits: Mutex::new((vec![], long_ago)),
        waiting: AtomicBool::new(false),
    };
    walk.build_parallel().run(|| {
        let (sh, re, b, mut searcher) = (&sh, re.clone(), &b, b.build());
        Box::new(move |entry| {
            if run.stopped() || sh.full.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            let entry = match entry {
                Ok(e) => e,
                Err(e) => {
                    sh.error(e);
                    return WalkState::Continue;
                }
            };
            let kind = entry.file_type();
            let folder = kind.is_some_and(|t| t.is_dir()) || (entry.path_is_symlink() && entry.path().is_dir());
            let explicit = entry.depth() == 0 && !folder;
            if !explicit && !kind.is_some_and(|t| t.is_file()) {
                return WalkState::Continue;
            }
            searcher.set_binary_detection(if explicit { BinaryDetection::convert(0) } else { BinaryDetection::quit(0) });
            match one_file(s, sh, &re, &mut searcher, entry.path(), one) {
                Err(_) if run.stopped() => {}
                Err(e) if e.to_string().contains("allocation limit") => sh.big.store(true, Ordering::Relaxed),
                Err(e) => sh.error(format!("{}: {e}", entry.path().display())),
                // A long line leaves a larger buffer behind. Whether a zero byte far down makes a file binary from its start
                // would then depend on what this thread read before; and the memory would stay.
                Ok(read) if read > BUFFER => searcher = b.build(),
                Ok(_) => {}
            }
            WalkState::Continue
        })
    });
    sh.send(&mut vec![], true);
    let mut texts = sh.texts.into_inner().unwrap();
    texts.sort(); // as `rg --sort path`; ripgrep's own order changes from run to run
    let between: &[u8] = if s.mode == Mode::Content && s.context > 0 { b"--\n" } else { b"" };
    let mut all = Vec::with_capacity(sh.size.load(Ordering::Relaxed));
    for (n, (_, t)) in texts.into_iter().enumerate() {
        if n > 0 {
            all.extend_from_slice(between);
        }
        all.extend_from_slice(&t);
    }
    let mut errors = sh.errors.into_inner().unwrap();
    errors.sort();
    let v = json!({ "id": id, "matched": sh.matched.into_inner(), "errors": errors, "big": sh.big.into_inner(), "full": sh.full.into_inner(), "stopped": run.stopped() });
    Ok((v, all))
}

/// Outside macOS ripgrep looks at a file that was named itself through a memory map, in one piece. A zero byte far down is
/// then met later than when the file is read in parts, so more of its lines are told. A map is not for us: a file that is
/// cut short meanwhile would end the whole back end, where it ends only ripgrep. Read into memory it gives the same answer;
/// a file larger than HEAP is left to ripgrep itself, as a line of that length is.
fn read<K: Sink<Error = io::Error>>(s: &Spec, searcher: &mut Searcher, re: &RegexMatcher, file: &mut Reading, sink: K, one: bool) -> io::Result<()> {
    let size = file.0.metadata().ok().filter(|m| m.is_file()).map(|m| m.len());
    if let Some(size) = size.filter(|_| s.whole && one) {
        if size > HEAP as u64 {
            return Err(io::Error::other("allocation limit: a file named itself, larger than this is meant for"));
        }
        let mut all = vec![];
        file.read_to_end(&mut all)?;
        return searcher.search_slice(re, &all, sink);
    }
    searcher.search_reader(re, file, sink)
}

fn one_file(s: &Spec, sh: &Shared, re: &RegexMatcher, searcher: &mut Searcher, path: &Path, one: bool) -> io::Result<usize> {
    let mut file = Reading(std::fs::File::open(path)?, sh, 0);
    if s.mode == Mode::Hits {
        let rel = path.strip_prefix(&s.cwd).unwrap_or(path);
        let rel = rel.to_str().unwrap_or("");
        let rel = if cfg!(windows) { rel.replace('\\', "/") } else { rel.into() };
        let mut sink = Hits { rel, sh, re, max_text: s.max_text, trim: s.trim, got: vec![] };
        let r = read(s, searcher, re, &mut file, &mut sink, one);
        if !sink.got.is_empty() {
            sh.send(&mut sink.got, false);
        }
        return r.map(|_| file.2);
    }
    let left = s.max_out.saturating_sub(sh.size.load(Ordering::Relaxed));
    let text = Text { v: vec![], left: left + 1, run: sh.run };
    let (matched, text) = if s.mode == Mode::Content {
        let mut p = StandardBuilder::new();
        p.path(!one).path_terminator(Some(0)).per_match_one_line(true).separator_context(Some(b"--".to_vec()));
        let mut p = p.build_no_color(text);
        let mut sink = p.sink_with_path(re, path);
        let r = read(s, searcher, re, &mut file, &mut sink, one);
        let m = sink.has_match();
        r?;
        (m, p.into_inner().into_inner())
    } else {
        let mut p = SummaryBuilder::new();
        let kind = if s.mode == Mode::Files { SummaryKind::PathWithMatch } else { SummaryKind::Count };
        p.kind(kind).path(!one || s.mode == Mode::Files).path_terminator(Some(0)).exclude_zero(true);
        let mut p = p.build_no_color(text);
        let mut sink = p.sink_with_path(re, path);
        let r = read(s, searcher, re, &mut file, &mut sink, one);
        let m = sink.has_match();
        r?;
        (m, p.into_inner().into_inner())
    };
    if matched {
        sh.matched.store(true, Ordering::Relaxed);
    }
    if !text.v.is_empty() {
        if sh.size.fetch_add(text.v.len(), Ordering::Relaxed) + text.v.len() >= s.max_out {
            sh.full.store(true, Ordering::Relaxed);
        }
        sh.texts.lock().unwrap().push((path.into(), text.v));
    }
    Ok(file.2)
}

/// The printed text of one file, up to what the whole search may still give; the rest is thrown away.
struct Text<'a> {
    v: Vec<u8>,
    left: usize,
    run: &'a Run,
}
impl Write for Text<'_> {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        if self.run.stopped() {
            return Err(io::ErrorKind::BrokenPipe.into()); // not `Interrupted`: that one is tried again
        }
        let n = b.len().min(self.left);
        self.v.extend_from_slice(&b[..n]);
        self.left -= n;
        Ok(b.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Matches as `[path, line, column, text]`, as Akron reads them from `rg --json`: the column counts UTF-16 units from 1,
/// and a line or a path that is not UTF-8 has no text.
struct Hits<'a> {
    rel: String,
    sh: &'a Shared<'a>,
    re: &'a RegexMatcher,
    max_text: usize,
    trim: bool,
    got: Vec<Value>,
}
impl Sink for &mut Hits<'_> {
    type Error = io::Error;
    fn matched(&mut self, _: &Searcher, m: &SinkMatch<'_>) -> io::Result<bool> {
        let range = m.bytes_range_in_buffer();
        let line = m.bytes();
        let end = range.end - line.ends_with(b"\n") as usize;
        let mut at = None;
        self.re
            .find_iter_at(&m.buffer()[..end], range.start, |f| {
                if f.start() < range.end {
                    at = Some(f.start() - range.start);
                }
                false
            })
            .map_err(io::Error::other)?;
        let line = std::str::from_utf8(line).unwrap_or("");
        let column = at.map_or(1, |at| column(line, at) + 1);
        let line = match line.strip_suffix('\n') {
            _ if self.trim => line.trim_matches(js_space),
            Some(l) => l.strip_suffix('\r').unwrap_or(l),
            None => line,
        };
        while !self.sh.run.take() {
            // Node says `more` or `stop` only when it has seen every hit: also those of other threads that stand here.
            self.sh.send(&mut self.got, true);
            if self.sh.run.stopped() {
                return Ok(false);
            }
            self.sh.run.wait();
        }
        self.sh.matched.store(true, Ordering::Relaxed);
        self.got.push(json!([self.rel, m.line_number().unwrap_or(1), column, cut(line, self.max_text)]));
        Ok(true)
    }
}

/// How many UTF-16 units stand before byte `at`.
fn column(line: &str, at: usize) -> usize {
    line.char_indices().take_while(|(i, c)| i + c.len_utf8() <= at).map(|(_, c)| c.len_utf16()).sum()
}

/// What JavaScript's `trim` takes away.
fn js_space(c: char) -> bool {
    c == '\u{FEFF}' || (c != '\u{85}' && c.is_whitespace())
}

/// The start of a line, at least `max` UTF-16 units of it when it has them (JavaScript cuts it exactly).
fn cut(line: &str, max: usize) -> &str {
    let mut n = 0;
    for (i, c) in line.char_indices() {
        if n >= max {
            return &line[..i];
        }
        n += c.len_utf16();
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_and_cuts_count_like_javascript() {
        assert_eq!(column("aß\u{1F600}x", 0), 0);
        assert_eq!(column("aß\u{1F600}x", 3), 2);
        assert_eq!(column("aß\u{1F600}x", 7), 4);
        assert_eq!(column("ab", 99), 2);
        assert_eq!(cut("a\u{1F600}bc", 2), "a\u{1F600}");
        assert_eq!(cut("abc", 3), "abc");
        assert_eq!(cut("abcd", 3), "abc");
    }

    #[test]
    fn hits_wait_for_room_and_end_when_stopped() {
        let run = Arc::new(Run::default());
        run.room.store(2, Ordering::Relaxed);
        assert!(run.take() && run.take() && !run.take() && !run.take());
        run.room.fetch_add(1, Ordering::Relaxed);
        assert!(run.take() && !run.take());
        let other = run.clone();
        let t = std::thread::spawn(move || {
            while !other.stopped() {
                other.wait();
            }
        });
        run.stop();
        t.join().unwrap();
    }

    #[test]
    fn spaces_are_those_of_javascript() {
        assert_eq!("\u{FEFF}\u{A0} a b\t\r\n".trim_matches(js_space), "a b");
        assert_eq!("\u{85}a".trim_matches(js_space), "\u{85}a");
    }
}
